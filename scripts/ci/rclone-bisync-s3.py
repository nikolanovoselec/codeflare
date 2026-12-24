#!/usr/bin/env python3
"""CI-only real bisync/S3 regression, using isolated files and dummy credentials."""
import collections
import http.client
import http.server
import hashlib
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import threading
import time
import xml.etree.ElementTree as ET
from urllib.parse import parse_qs, parse_qsl, urlencode, urlsplit, urlunsplit

binary = str(Path(sys.argv[1]).resolve())
server_binary = str(Path(os.environ["RCLONE_S3_FIXTURE_BINARY"]).resolve())
counts = collections.Counter()
metadata_evidence = collections.deque(maxlen=8)
race_file = None
race_armed = False
race_at_list = False
completion_pagination_armed = False
completion_page_served = False
completion_token_used = False


def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


backend_port = free_port()


class Proxy(http.server.BaseHTTPRequestHandler):
    def log_message(self, *_args):
        pass

    def forward(self):
        global race_armed, completion_page_served, completion_token_used
        counts[self.command] += 1
        if self.command == "GET" and ("list-type=" in self.path or "delimiter=" in self.path):
            counts["LIST"] += 1
            query = parse_qs(urlsplit(self.path).query)
            if query.get("prefix", [""])[0]:
                counts["COMPLETION_LIST"] += 1
        query = parse_qs(urlsplit(self.path).query)
        race_boundary = (self.command == "HEAD" and not race_at_list and self.path.split("?")[0] == "/bucket/racing.jsonl") or (race_at_list and self.command == "GET" and query.get("prefix") == ["racing.jsonl"])
        if race_armed and race_boundary:
            rival = http.client.HTTPConnection("127.0.0.1", backend_port, timeout=30)
            rival.request("PUT", "/bucket/racing.jsonl", b"other writer\n")
            response = rival.getresponse()
            response.read()
            assert response.status < 300
            rival.close()
            race_armed = False
        data = self.rfile.read(int(self.headers.get("Content-Length", "0")))
        connection = http.client.HTTPConnection("127.0.0.1", backend_port, timeout=30)
        try:
            continuation_followup = query.get("continuation-token") == ["codeflare-page-2"]
            if continuation_followup:
                completion_token_used = True
                parsed_path = urlsplit(self.path)
                backend_query = [(name, value) for name, value in parse_qsl(parsed_path.query, keep_blank_values=True) if name != "continuation-token"]
                backend_path = urlunsplit(("", "", parsed_path.path, urlencode(backend_query), ""))
            else:
                backend_path = self.path
            # serve s3 otherwise maps the mtime metadata onto the local file's
            # LastModified. Real S3 does not: emulate its server-time semantics.
            # The isolated loopback fixture permits anonymous requests only here.
            headers = {name: value for name, value in self.headers.items()
                       if name.lower() not in ("x-amz-meta-mtime", "authorization")}
            headers["Connection"] = "close"
            # gofakes3 v0.0.4 has no UploadPartCopy handler. Supply actual source
            # bytes through its existing multipart store, not a canned success.
            part_copy = self.command == "PUT" and "partNumber" in query and self.headers.get("x-amz-copy-source")
            if part_copy:
                source = http.client.HTTPConnection("127.0.0.1", backend_port, timeout=30)
                try:
                    source_headers = {"Range": self.headers["x-amz-copy-source-range"]}
                    if self.headers.get("x-amz-copy-source-if-match"):
                        source_headers["If-Match"] = self.headers["x-amz-copy-source-if-match"]
                    source.request("GET", "/" + part_copy.lstrip("/"), headers=source_headers)
                    source_response = source.getresponse()
                    data = source_response.read(8 * 1024 * 1024 + 1)
                    # gofakes3 emits Content-Range and ranged bytes but leaves
                    # the status at 200. Require the exact requested range either way.
                    assert source_response.status in (200, 206), f"Fixture copy source failed: {source_response.status}"
                    requested = source_headers["Range"].removeprefix("bytes=")
                    start, end = (int(value) for value in requested.split("-"))
                    returned = source_response.getheader("Content-Range", "")
                    assert returned.startswith(f"bytes {start}-{end}/"), f"Fixture returned wrong range: {returned}"
                    assert len(data) == end - start + 1, "Fixture copy source range was incomplete"
                    if source_headers.get("If-Match"):
                        assert source_response.getheader("ETag") == source_headers["If-Match"], "Fixture copy source identity changed"
                    assert len(data) <= 8 * 1024 * 1024, "Fixture copy part exceeds bounded size"
                finally:
                    source.close()
                headers = {name: value for name, value in headers.items()
                           if not name.lower().startswith("x-amz-copy-") and name.lower() not in ("content-length", "content-md5", "x-amz-content-sha256")}
                headers["Content-Length"] = str(len(data))
            connection.request(self.command, backend_path, data, headers)
            response = connection.getresponse()
            body = response.read()
            synthetic_page = (
                completion_pagination_armed
                and not completion_page_served
                and self.command == "GET"
                and query.get("prefix") == ["session.jsonl"]
                and "continuation-token" not in query
                and response.status == 200
            )
            if synthetic_page:
                listing = ET.fromstring(body)
                contents = listing.findall("{*}Contents")
                sibling = next(item for item in contents if item.findtext("{*}Key") == "session.jsonl.conflict-existing")
                for item in contents:
                    listing.remove(item)
                listing.append(sibling)
                listing.find("{*}IsTruncated").text = "true"
                key_count = listing.find("{*}KeyCount")
                if key_count is not None:
                    key_count.text = "1"
                token = ET.SubElement(listing, listing.tag.replace("ListBucketResult", "NextContinuationToken"))
                token.text = "codeflare-page-2"
                body = ET.tostring(listing, encoding="utf-8", xml_declaration=True)
                completion_page_served = True
            if part_copy and response.status == 200:
                assert response.getheader("ETag"), "Fixture upload part omitted its ETag"
                result = ET.Element("CopyPartResult")
                ET.SubElement(result, "LastModified").text = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
                ET.SubElement(result, "ETag").text = response.getheader("ETag")
                body = ET.tostring(result, encoding="utf-8")
            if self.command == "HEAD" and self.path.split("?")[0] == "/bucket/session.jsonl":
                metadata_evidence.append({"method": "HEAD", "modified": response.getheader("Last-Modified"), "etag": response.getheader("ETag")})
            elif self.command == "GET" and ("list-type=" in self.path or "delimiter=" in self.path):
                metadata_evidence.append({"method": "LIST", "body": body[:6000].decode(errors="replace")})
            if (self.command == "PUT" and "partNumber=" not in self.path or self.command == "POST" and "uploadId=" in self.path) and race_file is not None and self.path.split("?")[0] == "/bucket/racing.jsonl" and response.status < 300:
                race_armed = True
            self.send_response(response.status)
            for name, value in response.getheaders():
                if name.lower() not in ("connection", "transfer-encoding") and not ((part_copy or synthetic_page) and name.lower() in ("content-length", "content-type")):
                    self.send_header(name, value)
            if synthetic_page:
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Content-Type", "application/xml")
            elif part_copy:
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Content-Type", "application/xml")
            self.end_headers()
            self.wfile.write(body)
        finally:
            connection.close()

    do_GET = do_HEAD = do_PUT = do_POST = do_DELETE = forward


def test_recovery_archive_filters(run, root, server_root):
    """REQ-STOR-258 AC1–AC3: isolate/preserve archives without changing live-file sync."""
    entrypoint = (Path(__file__).resolve().parents[2] / "entrypoint.sh").read_text()
    start = entrypoint.index('if [ "${SESSION_MODE:-default}" = "advanced" ]; then')
    common = entrypoint.index("RCLONE_FILTERS_COMMON=(", start)
    end = entrypoint.index("# ============================================================================\n# Recovery filter", common)
    filter_source = entrypoint[start:end]
    policy_source = entrypoint[entrypoint.index("prepare_managed_resource_filter() {"):entrypoint.index("# Step 1: One-way sync FROM R2 TO local")]
    runtime = root / "filter-runtime"
    (runtime / "sync").mkdir(parents=True)
    (runtime / "sync/recovery.filter").write_text("")
    def filters_for(session_mode, sync_mode, policy="mutable", home=None, digest="", release="", sync_policy_mode="include"):
        script = (f"SESSION_MODE={session_mode}\nSYNC_MODE={sync_mode}\nSYNC_POLICY_MODE={sync_policy_mode}\nSESSION_ID=filter-test\n"
                  f"CODEFLARE_RUNTIME_ROOT='{runtime}'\nUSER_HOME='{home or runtime}'\n"
                  f"MANAGED_RESOURCE_POLICY={policy}\nREMOTE_CURATION_RELEASE_DIGEST={release}\nMANAGED_RESOURCE_PATHS_DIGEST={digest}\n"
                  'MANAGED_RESOURCE_FILTER_FILE="$CODEFLARE_RUNTIME_ROOT/sync/managed.filter"\n'
                  'RECOVERY_FILTER_FILE="$CODEFLARE_RUNTIME_ROOT/sync/recovery.filter"\n'
                  + filter_source + policy_source + '\ncompose_rclone_filters\nprintf "%s\\0" "${RCLONE_EFFECTIVE_FILTERS[@]}"')
        output = subprocess.check_output(["bash", "-eu", "-c", script], timeout=10)
        return output.decode().rstrip("\0").split("\0")
    live = {
        ".codeflare/review-state/v1/repo/branch/review.json": b"live review\n",
        ".codeflare/herdr/sessions/cf-filter-test/session.json": b"live structure\n",
        ".codeflare/ide-ui-state.json": b"live IDE state\n",
        ".pi/agent/sessions/session.jsonl": b"live transcript\n",
        "Vault/note.md": b"live vault\n",
        "Uploads/upload.txt": b"live upload\n",
        "Temporary/draft.txt": b"live draft\n",
    }
    archive_prefix = ".cache/codeflare-recovery/baseline/"
    archives = {archive_prefix + name: b"preserved remote " + content for name, content in live.items()}
    # REQ-STOR-053: use flat S3 keys, not only local directory traversal.
    python_artifacts = {
        prefix + name: b"preserved remote Python artifact\n"
        for prefix in ("", "Uploads/", "Temporary/", "Vault/", ".config/opencode/")
        for name in (".venv/pyvenv.cfg", ".venv-ytdlp/lib/module.py", "__pycache__/module.pyc", "module.pyc", "module.pyo")
    }
    bucket = server_root / "filters"
    for name, content in {**live, **archives, **python_artifacts}.items():
        path = bucket / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content)

    for session_mode in ("default", "advanced"):
        for sync_mode in ("none", "metadata", "full"):
            filters = filters_for(session_mode, sync_mode)
            expected = {name for name in live if session_mode == "advanced" or not name.startswith("Vault/")}
            listed = set(run("lsf", "fixture:filters", "-R", "--files-only", "--fast-list", *filters).decode().splitlines())
            assert listed == expected, f"Archive escaped filters in {session_mode}/{sync_mode}: {listed ^ expected}"
            local = root / f"filter-local-{session_mode}-{sync_mode}"
            local_archive = local / (archive_prefix + ".codeflare/ide-ui-state.json")
            local_archive.parent.mkdir(parents=True)
            local_archive.write_bytes(b"preserved local archive\n")
            local_python = local / ".venv-local/pyvenv.cfg"
            local_python.parent.mkdir(parents=True)
            local_python.write_bytes(b"preserved local environment\n")
            run("sync", "fixture:filters", str(local), "--fast-list", *filters)
            for name in python_artifacts:
                assert not (local / name).exists(), f"Restored excluded Python artifact: {name}"
            for name in expected:
                assert (local / name).read_bytes() == live[name], f"Live restore failed: {name}"
            sync_args = ("bisync", str(local), "fixture:filters", "--workdir", str(root / f"filter-state-{session_mode}-{sync_mode}"),
                         "--use-server-modtime", "--fast-list", "--check-sync=false", "--ignore-checksum", *filters)
            run(*sync_args, "--resync")
            run(*sync_args)
            assert local_python.read_bytes() == b"preserved local environment\n", "Restore/bisync altered excluded local environment"
            assert not (bucket / ".venv-local/pyvenv.cfg").exists(), "Uploaded excluded local environment"
            for name, content in python_artifacts.items():
                assert (bucket / name).read_bytes() == content, f"Changed excluded remote Python artifact: {name}"
            assert local_archive.read_bytes() == b"preserved local archive\n", "Restore/bisync overwrote local archive"
            assert {str(path.relative_to(local)) for path in (local / ".cache").rglob("*") if path.is_file()} == {
                str(local_archive.relative_to(local))
            }, "Restore/bisync downloaded remote archives"
            for name, content in archives.items():
                assert (bucket / name).read_bytes() == content, f"Bisync changed/deleted remote archive: {name}"
    # The actual composed production policy must also govern flat S3 keys.
    durable = {".gemini/settings.json": b"settings", ".pi/agent/skills/impeccable/scripts/live-browser.js": b"native",
               ".claude/skills/impeccable/scripts/live/custom.mjs": b"custom",
               ".pi/agent/packages/pi-smart-compact-10.6.2-local/main.ts": b"custom source",
               ".pi/agent/future/nested/state.opaque": b"future SDK state\0",
               ".pi/web-search.json": b"user workflow choice\n",
               ".pi/recovery/config-archive/original.json": b"original config\n",
               ".pi/future-sdk/nested/state.opaque": b"future Pi state\0",
               ".impeccable/config.json": b"tool configuration\n",
               ".pi/agent/npm/package-lock.json": b"lock\n",
               ".pi/agent/npm/custom/src/main.ts": b"custom source\n",
               ".claude/mcp.migrated.archive": b"recovery\n",
               ".pi/agent/mcp.json.migrated": b"migrated config\n",
               ".vscode-oss-shared/sharedStorage/state.vscdb": b"durable DB bytes\0",
               ".local/share/chrome-devtools-mcp/user-config.json": b"personal settings",
               "Documentation/new.md": b"docs\n", "Examples/blob.bin": b"\0binary",
               "Vault/attachment.bin": b"\0vault",
               "Vault/graphify-out/vault-graph.json": b"graph\n",
               "Vault/graphify-out/vault-extract-manifest.json": b"manifest\n",
               "Vault/graphify-out/vault-extract-initialized": b"initialized\n",
               "workspace/repo/.git/HEAD": b"git\n", "workspace/repo/untracked.bin": b"\0untracked",
               "workspace/repo/CLAUDE.md": b"instructions\n"}
    fallback = {"unknown-home/file": b"unknown file", ".unknown-sdk/auth.json": b"unknown config",
                "nested/.claude/settings.json": b"nested configuration"}
    denied = {".pi/agent/sessions/project/id.jsonl.pre-trim-20261103T102844Z.gz": b"pre-trim",
              ".pi/agent/compact-backups/session.md": b"backup",
              ".pi/agent/memory-trial-backup/settings.json": b"trial",
              ".pi/recovery/mcp-preseed-20261103T211849Z/settings.json": b"snapshot",
              ".gemini/context-mode/sessions/test.json": b"cache",
              ".pi/agent/packages/pi-smart-compact-10.6.2/dist/index.js": b"retired",
              ".claude/skills/impeccable/scripts/build-phase.mjs": b"retired",
              ".pi/agent/skills/impeccable/scripts/live/frameworks/index.mjs": b"retired",
              ".cache/root-state": b"cache", ".cache/nested/file": b"cache",
              ".venv/pyvenv.cfg": b"environment", ".venv-tools/bin/python": b"environment",
              ".impeccable/update-check.json": b"counter", ".impeccable/staleness-check.json": b"counter",
              ".config/other/auth.json": b"excluded config", ".local/share/chrome-devtools-mcp/telemetry_state.json": b"counter", ".pi/agent/new/.cache/file": b"cache",
              ".pi/agent/new/node_modules/package/index.js": b"dependency",
              "Vault/graphify-out/derived.bin": b"derived",
              ".claude.json.backup.123": b"auto backup", ".claude/backups/settings.before.json": b"auto backup",
              ".claude/commands.bak.123": b"auto backup", ".claude/settings.json.bak123": b"auto backup",
              ".claude/skills.bak.123/skill.md": b"auto backup", ".claude/history.jsonl": b"command history"}
    managed = {".codeflare/managed-extensions.json": b"metadata\n",
               ".pi/agent/extensions/managed.ts": b"managed\n"}
    matrix_bucket = server_root / "policy-matrix"
    for name, content in {**durable, **fallback, **denied, **managed}.items():
        destination = matrix_bucket / name
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination.write_bytes(content)
    release = hashlib.sha256(b"synthetic-release").hexdigest()
    for sync_policy_mode in ("include", "exclude"):
        for session_mode in ("default", "advanced"):
            for sync_mode in ("none", "metadata", "full"):
                for curation in (False, True):
                    for immutable in (False, True):
                        policy = "immutable" if curation and immutable else "mutable"
                        home = root / f"policy-home-{sync_policy_mode}-{session_mode}-{sync_mode}-{curation}-{immutable}"
                        (home / ".codeflare").mkdir(parents=True)
                        document = {"schemaVersion": 1, "releaseDigest": release, "resourcePolicy": policy,
                                    "paths": sorted([*managed, ".codeflare/managed-paths.json"]), "resourceRoots": []}
                        raw = (json.dumps(document, separators=(",", ":")) + "\n").encode()
                        (home / ".codeflare/managed-paths.json").write_bytes(raw)
                        filters = filters_for(session_mode, sync_mode, policy, home, hashlib.sha256(raw).hexdigest(), release, sync_policy_mode)
                        expected = {name for name in durable if
                                    (not name.startswith("Vault/") or session_mode == "advanced") and
                                    (not name.startswith("workspace/") or sync_mode == "full" or
                                     (sync_mode == "metadata" and name.endswith("/CLAUDE.md")))}
                        if sync_policy_mode == "exclude":
                            expected.update(fallback)
                        if policy == "mutable":
                            expected.update(managed)
                        listed = set(run("lsf", "fixture:policy-matrix", "-R", "--files-only", "--fast-list", *filters).decode().splitlines())
                        assert listed == expected, f"Production policy mismatch {sync_policy_mode}/{session_mode}/{sync_mode}/{curation}/{immutable}: {listed ^ expected}"
                        restored = home / "restored"
                        run("copy", "fixture:policy-matrix", str(restored), "--fast-list", *filters)
                        for name in expected:
                            assert (restored / name).read_bytes() == {**durable, **fallback, **managed}[name]
                        for name in {**durable, **fallback, **denied, **managed}:
                            assert (restored / name).exists() == (name in expected), f"Wrong restored admission: {name}"
                        upload_bucket = f"policy-upload-{sync_policy_mode}-{session_mode}-{sync_mode}-{curation}-{immutable}"
                        run("copy", str(restored), f"fixture:{upload_bucket}", "--fast-list", *filters)
                        uploaded = set(run("lsf", f"fixture:{upload_bucket}", "-R", "--files-only", "--fast-list").decode().splitlines())
                        assert uploaded == expected, f"Wrong upload admission: {uploaded ^ expected}"
                        for name in expected:
                            assert (server_root / upload_bucket / name).read_bytes() == {**durable, **fallback, **managed}[name]
    for sync_policy_mode in ("include", "exclude"):
        # Exclusive vetoes precede positives during actual S3 transfers, including
        # the metadata overlap and a retired path carried by the policy.
        exclusive_home = root / f"exclusive-home-{sync_policy_mode}"
        (exclusive_home / ".codeflare").mkdir(parents=True)
        exclusive_paths = sorted([*managed, ".codeflare/managed-paths.json", ".pi/agent/extensions/synthetic-retired.ts"])
        raw = (json.dumps({"schemaVersion": 1, "releaseDigest": release, "resourcePolicy": "exclusive",
                           "paths": exclusive_paths, "resourceRoots": [".pi/agent/extensions/"]}, separators=(",", ":")) + "\n").encode()
        (exclusive_home / ".codeflare/managed-paths.json").write_bytes(raw)
        exclusive_bucket = server_root / f"exclusive-policy-{sync_policy_mode}"
        protected = {**managed, ".pi/agent/extensions/personal.ts": b"root protected", ".pi/agent/extensions/synthetic-retired.ts": b"retired"}
        for name, content in protected.items():
            for base, prefix in ((exclusive_home, b"local "), (exclusive_bucket, b"remote ")):
                path = base / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(prefix + content)
        adjacent = exclusive_home / ".pi/agent/extensions-adjacent/user.ts"
        adjacent.parent.mkdir(parents=True)
        adjacent.write_bytes(b"adjacent ordinary")
        filters = filters_for("advanced", "full", "exclusive", exclusive_home, hashlib.sha256(raw).hexdigest(), release, sync_policy_mode)
        exclusive_args = ("bisync", str(exclusive_home), f"fixture:exclusive-policy-{sync_policy_mode}", "--workdir", str(root / f"exclusive-state-{sync_policy_mode}"),
                          "--use-server-modtime", "--fast-list", "--check-sync=false", "--ignore-checksum", *filters)
        run(*exclusive_args, "--resync", "--resync-mode", "newer")
        run(*exclusive_args)
        for name, content in protected.items():
            assert (exclusive_home / name).read_bytes() == b"local " + content
            assert run("cat", f"fixture:exclusive-policy-{sync_policy_mode}/{name}") == b"remote " + content
        assert run("cat", f"fixture:exclusive-policy-{sync_policy_mode}/.pi/agent/extensions-adjacent/user.ts") == b"adjacent ordinary"
    # Scope changes rebaseline without deleting either side's newly excluded data;
    # ordinary allowed deletions still converge in both directions.
    scope_home = root / "scope-home"
    scope_bucket = server_root / "scope-policy"
    for base, files in ((scope_home, {".pi/agent/anchor": b"anchor", ".pi/agent/local-delete": b"delete",
                                      "workspace/untracked.bin": b"workspace", "unknown-home/old": b"local excluded"}),
                        (scope_bucket, {".pi/agent/remote-delete": b"delete", "unknown-home/old": b"remote excluded"})):
        for name, content in files.items():
            destination = base / name
            destination.parent.mkdir(parents=True, exist_ok=True)
            destination.write_bytes(content)
    def scope_sync(filters, *extra):
        run("bisync", str(scope_home), "fixture:scope-policy", "--workdir", str(root / "scope-state"),
            "--use-server-modtime", "--fast-list", "--check-sync=false", "--ignore-checksum", *filters, *extra)
    filters = filters_for("advanced", "full")
    scope_sync(filters, "--resync", "--resync-mode", "newer")
    filters = filters_for("advanced", "none")
    scope_sync(filters, "--resync", "--resync-mode", "newer")
    (scope_home / ".pi/agent/local-delete").unlink()
    run("deletefile", "fixture:scope-policy/.pi/agent/remote-delete")
    scope_sync(filters)
    assert not (scope_bucket / ".pi/agent/local-delete").exists()
    assert not (scope_home / ".pi/agent/remote-delete").exists()
    assert (scope_bucket / "workspace/untracked.bin").read_bytes() == b"workspace"
    assert (scope_bucket / "unknown-home/old").read_bytes() == b"remote excluded"
    assert (scope_home / "unknown-home/old").read_bytes() == b"local excluded"
    for initial_mode, next_mode in (("include", "exclude"), ("exclude", "include")):
        local = root / f"flip-{initial_mode}"
        bucket_name = f"flip-{initial_mode}"
        bucket = server_root / bucket_name
        for base in (local, bucket):
            for name, content in {".pi/agent/anchor": b"anchor", ".pi/agent/delete-after-flip": b"ordinary", "unknown-home/file": b"original"}.items():
                path = base / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(content)
        def flip_sync(filters, *extra):
            run("bisync", str(local), f"fixture:{bucket_name}", "--workdir", str(root / f"flip-state-{initial_mode}"),
                "--use-server-modtime", "--fast-list", "--check-sync=false", "--ignore-checksum", *filters, *extra)
        filters = filters_for("advanced", "full", sync_policy_mode=initial_mode)
        flip_sync(filters, "--resync", "--resync-mode", "newer")
        if next_mode == "include":
            (local / "unknown-home/file").write_bytes(b"independent local")
            run("rcat", f"fixture:{bucket_name}/unknown-home/file", data=b"independent remote")
        else:
            os.utime(local / "unknown-home/file", (946684800, 946684800))
            run("rcat", f"fixture:{bucket_name}/unknown-home/file", data=b"new remote")
        filters = filters_for("advanced", "full", sync_policy_mode=next_mode)
        flip_sync(filters, "--resync", "--resync-mode", "newer")
        assert (local / "unknown-home/file").read_bytes() == (b"independent local" if next_mode == "include" else b"new remote")
        assert run("cat", f"fixture:{bucket_name}/unknown-home/file") == (b"independent remote" if next_mode == "include" else b"new remote")
        (local / ".pi/agent/delete-after-flip").unlink()
        flip_sync(filters)
        assert not (bucket / ".pi/agent/delete-after-flip").exists()
    print("PASS: all 48 effective policy configurations select and restore exact flat S3 bytes")
    print("PASS: home-cache archives stay outside flat S3 listings, restore and bisync in all six mode combinations")


def test_server_modtime_sync():
    """REQ-STOR-003 / REQ-STOR-042 / REQ-STOR-043: real per-side bookkeeping, conflict preservation and request bounds."""
    global race_file, race_at_list, completion_pagination_armed, completion_page_served, completion_token_used
    with tempfile.TemporaryDirectory(prefix="rclone-bisync-ci-") as directory:
        root = Path(directory)
        local = root / "local"
        local.mkdir()
        server_root = root / "server"
        (server_root / "bucket").mkdir(parents=True)
        (server_root / "ordering").mkdir()
        proxy = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Proxy)
        thread = threading.Thread(target=proxy.serve_forever, daemon=True)
        thread.start()
        config = root / "rclone.conf"
        config.write_text(f"[fixture]\ntype = s3\nprovider = Other\naccess_key_id = fixture\nsecret_access_key = fixture\nendpoint = http://127.0.0.1:{proxy.server_port}\nforce_path_style = true\nno_check_bucket = true\nuse_multipart_etag = false\n")
        server_log = (root / "server.log").open("wb")
        server = subprocess.Popen([server_binary, "serve", "s3", str(server_root), "--addr", f"127.0.0.1:{backend_port}"], stdout=server_log, stderr=subprocess.STDOUT)

        def run(*args, data=None):
            result = subprocess.run([binary, "--config", str(config), "--retries", "1", "--low-level-retries", "1", *args], input=data, capture_output=True, timeout=90)
            if result.returncode:
                raise RuntimeError(f"rclone {args} failed:\n{result.stderr.decode()}")
            return result.stdout

        def sync(*args):
            return run("bisync", str(local), "fixture:bucket", "--workdir", str(root / "state"), "--use-server-modtime", "--fast-list", "--check-sync=false", "--ignore-checksum", "--conflict-resolve", "newer", "--log-level", "DEBUG", "--log-file", str(root / "bisync.log"), *args)

        def listing_snapshot():
            return {path.name: path.read_text() for path in (root / "state").glob("*.lst")}

        baseline = {}

        try:
            for _ in range(100):
                if server.poll() is not None:
                    raise RuntimeError("S3 fixture exited: " + (root / "server.log").read_text())
                try:
                    with socket.create_connection(("127.0.0.1", backend_port), timeout=0.1):
                        break
                except OSError:
                    time.sleep(0.1)
            else:
                raise RuntimeError("S3 fixture did not become ready")
            if "--expect-false-conflict" not in sys.argv:
                test_recovery_archive_filters(run, root, server_root)
            # S3 lists lexicographically, even when a longer prefix-match is older.
            run("rcat", "fixture:ordering/key-long", data=b"older\n")
            time.sleep(0.05)
            run("rcat", "fixture:ordering/key", data=b"newer\n")
            connection = http.client.HTTPConnection("127.0.0.1", proxy.server_port, timeout=30)
            try:
                connection.request("GET", "/ordering?list-type=2&prefix=key&max-keys=1")
                response = connection.getresponse()
                listing = ET.fromstring(response.read())
                assert response.status == 200
                assert listing.findtext("{*}Contents/{*}Key") == "key", "S3 fixture must paginate by key, not modification time"
            finally:
                connection.close()
            transcript = local / "session.jsonl"
            transcript.write_bytes(b"original\n")
            os.utime(transcript, (time.time() - 600, time.time() - 600))
            for index in range(12):
                (local / f"unchanged-{index}").write_text("unchanged\n")
            # One remote-origin file stays unchanged even with the unpatched bug,
            # so the all-files-changed guard does not mask the intended reproduction.
            run("rcat", "fixture:bucket/sentinel", data=b"unchanged remote anchor\n")
            sync("--resync")
            baseline = listing_snapshot()
            run("rcat", "fixture:bucket/session.jsonl.conflict-existing", data=b"preserved sibling\n")
            sync()
            time.sleep(1.1)
            transcript.write_bytes(b"original\nappend\n")
            completion_pagination_armed = True
            completion_page_served = False
            completion_token_used = False
            before = counts.copy()
            sync()
            changed = counts - before
            local_conflicts = {path.name for path in local.glob("session.jsonl.conflict*")}
            remote_conflicts = {name for name in run("lsf", "fixture:bucket").decode().splitlines() if name.startswith("session.jsonl.conflict")}
            unexpected_conflicts = (local_conflicts | remote_conflicts) - {"session.jsonl.conflict-existing"}
            if "--expect-false-conflict" in sys.argv:
                assert not completion_page_served, "Unpatched rclone now performs a completion lookup; review/remove the patch"
                assert not completion_token_used, "Unpatched rclone now follows the completion pagination token; review/remove the patch"
                assert changed["COMPLETION_LIST"] == 0, f"Unpatched rclone unexpectedly performed a completion lookup: {changed}"
                print("RED: unpatched rclone performed no completion lookup")
                return
            assert not unexpected_conflicts, f"Own upload caused false conflict copies: {unexpected_conflicts}"
            assert completion_page_served, "Completion lookup did not exercise the synthetic sibling page"
            assert completion_token_used, "Completion lookup did not use the supplied continuation token"
            assert changed["COMPLETION_LIST"] == 2, f"Expected the exact destination lookup to consume two pages: {changed}"
            assert changed["HEAD"] <= 4, f"One upload introduced unrelated HEAD requests: {changed}"
            assert run("cat", "fixture:bucket/session.jsonl") == transcript.read_bytes()
            before = counts.copy()
            sync()
            idle = counts - before
            assert idle["COMPLETION_LIST"] == 0, f"Unchanged cycle performed completion lookups: {idle}"
            assert idle["HEAD"] <= 1, f"Unchanged cycle introduced metadata HEAD scan: {idle}"
            # Same-size remote edits must still be detected by server modification time.
            time.sleep(1.1)
            remote = b"remote--\nchange\n"
            assert len(remote) == transcript.stat().st_size
            run("rcat", "fixture:bucket/session.jsonl", data=remote)
            sync()
            assert transcript.read_bytes() == remote, "Same-size remote edit was lost"
            before = counts.copy()
            sync()
            remote_idle = counts - before
            assert remote_idle["PUT"] == 0 and remote_idle["COMPLETION_LIST"] == 0, f"Remote-only edit was recopied: {remote_idle}"
            remote_edit_conflicts = {path.name for path in local.glob("session.jsonl.conflict*")} - {"session.jsonl.conflict-existing"}
            assert not remote_edit_conflicts, f"Remote-only edit created conflicts: {remote_edit_conflicts}"
            # Simultaneous divergence must preserve both versions, including the loser.
            time.sleep(1.1)
            ours, theirs = b"local divergent\n", b"other divergent\n"
            transcript.write_bytes(ours)
            os.utime(transcript, (time.time() - 120, time.time() - 120))
            run("rcat", "fixture:bucket/session.jsonl", data=theirs)
            sync()
            assert transcript.read_bytes() == theirs, "Newer remote version did not win"
            versions = {path.read_bytes() for path in local.glob("session*")}
            assert {ours, theirs}.issubset(versions), "Genuine divergent content was discarded"
            names = set(path.name for path in local.glob("session*"))
            for _ in range(2):
                sync()
                assert set(path.name for path in local.glob("session*")) == names, "Conflict copies multiplied on an unchanged cycle"
                assert {ours, theirs}.issubset({path.read_bytes() for path in local.glob("session*")})
            # Exercise both native multipart and generic OpenChunkWriter, at bounded sizes.
            large = root / "large.bin"
            large.write_bytes(b"0123456789abcdef" * (6 * 1024 * 1024 // 16))
            for streams in ("0", "2"):
                destination = f"fixture:bucket/large-{streams}.bin"
                run("copyto", str(large), destination, "--use-server-modtime", "--s3-upload-cutoff", "5Mi", "--s3-chunk-size", "5Mi", "--multi-thread-cutoff", "1Mi", "--multi-thread-streams", streams)
                assert run("cat", destination) == large.read_bytes(), "Large transfer changed content"
            # Prove multipart server-copy assembly before injecting a competing writer.
            run("copyto", "fixture:bucket/large-0.bin", "fixture:bucket/copied-large.bin", "--use-server-modtime", "--s3-copy-cutoff", "5Mi")
            assert run("cat", "fixture:bucket/copied-large.bin") == large.read_bytes(), "Multipart server copy changed content"
            # Another writer between PUT and HEAD cannot be accepted as our upload.
            racing_source = root / "racing.jsonl"
            racing_source.write_bytes(b"our upload--\n")
            race_file = server_root / "bucket/racing.jsonl"
            for mode in ("single", "multipart", "multithread", "server-copy", "multipart-server-copy", "after-head"):
                race_at_list = mode == "after-head"
                extra = ["--use-server-modtime"]
                source = str(racing_source)
                if mode in ("multipart", "multithread"):
                    source = str(large)
                    extra += ["--s3-upload-cutoff", "5Mi", "--s3-chunk-size", "5Mi", "--multi-thread-cutoff", "1Mi", "--multi-thread-streams", "0" if mode == "multipart" else "2"]
                elif mode in ("server-copy", "multipart-server-copy"):
                    source = "fixture:bucket/large-0.bin"
                    if mode == "multipart-server-copy":
                        extra += ["--s3-copy-cutoff", "5Mi"]
                try:
                    run("copyto", source, "fixture:bucket/racing.jsonl", *extra)
                except RuntimeError as error:
                    assert "object identity changed after upload" in str(error), str(error)
                else:
                    raise AssertionError(f"Post-upload writer was silently acknowledged: {mode}")
                assert race_file.read_bytes() == b"other writer\n", "Concurrent writer was deleted"
            print(f"PASS: resync, own-upload append, same-size remote edit, divergence, PUT/HEAD race; idle={dict(idle)}, upload={dict(changed)}")
        except Exception:
            print(f"Observed S3 metadata: {list(metadata_evidence)}", file=sys.stderr)
            print(f"Baseline listings: {baseline}", file=sys.stderr)
            print(f"Current listings: {listing_snapshot()}", file=sys.stderr)
            log = root / "bisync.log"
            if log.exists():
                print(log.read_text()[-100000:], file=sys.stderr)
            raise
        finally:
            server.terminate()
            server.wait(timeout=10)
            server_log.close()
            proxy.shutdown()
            proxy.server_close()


if __name__ == "__main__":
    test_server_modtime_sync()
