#!/usr/bin/env python3
"""merge-vault-graph.py - REQ-MEM-009 cumulative vault-graph merge.

Run merges with /root/.local/share/uv/tools/graphifyy/bin/python (NetworkX
and Graphify). The read-only --audit mode needs only Python's standard library.
Use the absolute, symlink-free <Vault>/graphify-out/vault-graph.json path.
Only a complete semantic extraction updates the canonical Vault graph.
Called inside a flock-guarded shell so concurrent vault writers cannot
interleave with the load+merge+persist critical section.
"""

from __future__ import annotations

import argparse
import hashlib
from collections import Counter
import json
import os
import re
import stat
import sys
import subprocess
import tempfile
from pathlib import Path
from typing import Any


def node_link_edges(blob: dict[str, Any]) -> list[dict[str, Any]]:
    """Return only structurally valid edge objects from node-link JSON."""
    items = blob.get("links", blob.get("edges", []))
    if not isinstance(items, list):
        return []
    return [
        item
        for item in items
        if isinstance(item, dict)
        and all(
            isinstance(item.get(field), str)
            for field in ("source", "target", "relation")
        )
        and (
            item.get("source_file") is None
            or isinstance(item.get("source_file"), str)
        )
    ]


def _source_key(vault: Path, item):
    """Compare paths lexically; keep each record's original POSIX spelling."""
    source = item.get("source_file")
    if not isinstance(source, str) or not source.strip():
        raise ValueError("missing Vault evidence source")
    path = vault / source
    if path.name == "Archive.md":
        return path, item.get("source_location")
    return (path,)


def _relation_key(item):
    return item.get("source"), item.get("target"), item.get("relation")


def edge_evidence_key(item: dict[str, Any], vault: Path) -> tuple[Any, ...]:
    """Keep normal edge identity stable and distinguish archived captures."""
    return (*_relation_key(item), *_source_key(vault, item))


def _observation_key(vault, item):
    # Distinct line locations and confidence evidence survive path aliasing.
    details = {k: v for k, v in item.items() if k != "source_file"}
    return _source_key(vault, item), json.dumps(details, sort_keys=True)


def dedupe_node_link_edges(blob: dict[str, Any], *, vault: Path = Path()) -> dict[str, Any]:
    """Return node-link JSON with one edge per semantic evidence identity."""
    unique: dict[tuple[Any, ...], dict[str, Any]] = {}
    observations = {}
    for item in node_link_edges(blob):
        key = edge_evidence_key(item, vault)
        unique.setdefault(key, item)
        for observation in item.get("also_seen", []):
            observations.setdefault(key, {}).setdefault(_observation_key(vault, observation), observation)
    for key, records in observations.items():
        unique[key] = {**unique[key], "also_seen": list(records.values())}
    edge_key = "links" if "links" in blob or "edges" not in blob else "edges"
    return {**blob, edge_key: list(unique.values())}


def merge_node_link_evidence(
    persisted: dict[str, Any], *evidence_blobs: dict[str, Any], vault: Path = Path()
) -> dict[str, Any]:
    """Combine whole records before projecting them into a simple graph."""
    nodes: dict[str, dict[str, Any]] = {}
    edges = node_link_edges(persisted)
    for blob in (persisted, *evidence_blobs):
        items = blob.get("nodes", [])
        if isinstance(items, list):
            for item in items:
                if isinstance(item, dict) and isinstance(item.get("id"), str):
                    nodes.setdefault(item["id"], item)
        if blob is not persisted:
            edges.extend(node_link_edges(blob))
    edge_key = "links" if "links" in persisted or "edges" not in persisted else "edges"
    merged = {**persisted, "nodes": list(nodes.values()), edge_key: edges}
    return dedupe_node_link_edges(merged, vault=vault)


def _document_sources(vault, saved, chunk):
    """Keep saved IDs. Scope colliding headings and their references to the containing file."""
    owners = {}
    def reserve(node):
        key = node.get('id')
        if not isinstance(key, str) or not key.strip():
            raise ValueError('invalid node identity')
        owner = _source_key(vault, node) if node.get('file_type') == 'document' else None
        if owners.setdefault(key, owner) != owner:
            raise ValueError('conflicting document identity')

    def scoped_id(owner, key):
        path = owner[0].relative_to(vault).as_posix()
        return 'heading_' + hashlib.sha256(f'{path}\0{key}'.encode()).hexdigest()

    saved_scopes = set()
    for node in saved:
        reserve(node)
        owner = owners[node['id']]
        if (owner and len(owner) == 1 and owner[0].is_relative_to(vault)
                and re.fullmatch(r'heading_[0-9a-f]{64}', node['id'])):
            saved_scopes.add(owner)
    documents = {(_source_key(vault, n), n['id']) for n in chunk['nodes'] if n.get('file_type') == 'document'}
    headings = {(_source_key(vault, edge), edge['target']) for edge in chunk['edges']
                if edge['relation'] == 'contains' and edge['source'] != edge['target']
                and (_source_key(vault, edge), edge['source']) in documents}
    renamed = {}
    for node in chunk['nodes']:
        if node.get('file_type') == 'document':
            owner, key = _source_key(vault, node), node.get('id')
            if (owner, key) in headings and len(owner) == 1 and owner[0].is_relative_to(vault):
                scoped = scoped_id(owner, key)
                if owners.get(scoped) == owner or (owners.get(key) is not None and owners[key] != owner):
                    if (owner, scoped) in documents:
                        raise ValueError('conflicting document identity')
                    node['id'] = renamed[owner, key] = scoped
        reserve(node)
    if not renamed and not saved_scopes:
        return

    collisions = {key for _, key in renamed}
    checked = set()

    def resolve(owner, key):
        if owner == owners.get(key):
            return key
        # A later batch may reference a bare ID without re-emitting its headings.
        # Check only foreign document references, once per distinct ID.
        if key not in checked and (owner, key) not in renamed and owners.get(key) is not None:
            checked.add(key)
            for candidate in saved_scopes:
                scoped = scoped_id(candidate, key)
                if owners.get(scoped) == candidate:
                    renamed[candidate, key] = scoped
                    collisions.add(key)
        if (owner, key) in renamed:
            return renamed[owner, key]
        if key in collisions:
            raise ValueError('ambiguous Vault heading reference')
        return key

    for edge in chunk['edges']:
        owner = _source_key(vault, edge)
        for field in ('source', 'target'):
            edge[field] = resolve(owner, edge[field])
    for group in chunk.get('hyperedges', []):
        owner = _source_key(vault, group)
        group['nodes'] = [resolve(owner, key) for key in group['nodes']]


def _group_key(group):
    return group["id"], group["relation"], frozenset(group["nodes"])


def _edge_table(blob):
    # Readers select one spelling; validating a union could hide lost links.
    if ("links" in blob) == ("edges" in blob):
        raise ValueError("expected one Vault edge table")
    edges = blob.get("links", blob.get("edges"))
    if not isinstance(edges, list):
        raise ValueError("invalid Vault edge table")
    return edges


def _sourceless_concept(node):
    return node.get("file_type") == "concept" and node.get("source_file") in (None, "")


class MissingSources(ValueError):
    """Safe to report: bounded counts and identifiers only."""

    def __init__(self, summary, counts):
        super().__init__(summary)
        self.counts = counts


def audit_sources(blob):
    """Check raw records before deduplication can hide a missing attribution."""
    counts = Counter()
    examples = {}

    def check(kind, item, *ids):
        source = item.get("source_file")
        if isinstance(source, str) and source.strip():
            return
        counts[kind] += 1
        if counts[kind] <= 4:
            # Never include labels, paths, text or terminal control characters.
            key = "->".join(re.sub(r"[^A-Za-z0-9_.:-]", "_", x[:40]) if isinstance(x, str) else "?" for x in ids)
            examples.setdefault(kind, []).append(key)

    for node in blob["nodes"]:
        if not _sourceless_concept(node):
            check("node", node, node.get("id"))
    for edge in _edge_table(blob):
        endpoints = edge.get("source"), edge.get("target")
        check("edge", edge, *endpoints)
        for observation in edge.get("also_seen", []):
            check("observation", observation, *endpoints)
    for container in (blob, blob.get("graph", {})):
        for group in container.get("hyperedges", []):
            check("hyperedge", group, group.get("id"))
    if counts:
        summary = "; ".join(f"{kind}={count} [{', '.join(examples[kind])}]" for kind, count in counts.items())
        raise MissingSources(f"Missing Vault evidence source: {summary}", counts)


def direct_stat(vault, path):
    """Never traverse links. Only FileNotFoundError proves absence."""
    if not path.is_relative_to(vault) or '..' in path.parts or path == vault:
        return None
    current = vault
    for part in path.relative_to(vault).parts:
        current /= part
        info = current.lstat()
        if stat.S_ISLNK(info.st_mode):
            return None
    return info


def witness_revision(vault, path):
    """Use the scanner exclusions and never traverse a linked directory."""
    rel = path.relative_to(vault).as_posix()
    if (rel.startswith('..') or '..' in path.parts or not rel.lower().endswith('.md')
            or rel in ('Index.md', 'README.md', 'CONFIG.md', 'STYLES.md', 'Raw/Sessions/Archive.md')
            or rel.startswith(('Memory/', 'Raw/Graphs/', 'graphify-out/', '.silverbullet/', 'Library/Codeflare/'))
            or (rel.startswith('Raw/Sessions/') and not re.fullmatch(r'Raw/Sessions/[^./][^/]*\.md', rel))):
        return None
    info = direct_stat(vault, path)
    if not info or not stat.S_ISREG(info.st_mode):
        return None
    return f'{info.st_dev}:{info.st_ino}:{info.st_ctime_ns}:{info.st_size}'


def verify_review(vault, questions, revisions):
    paths = {vault / source for question in questions for source in question['sources']}
    if not isinstance(revisions, dict) or set(revisions) != set(map(str, paths)):
        raise ValueError('incomplete Vault review revisions')
    for path in paths:
        revision = witness_revision(vault, path)
        if not revision or revisions[str(path)] != revision:
            raise ValueError('Vault review evidence changed')


def promote_observation(link, observations, index=0):
    identity = {key: link[key] for key in ('source', 'target', 'relation', 'weight') if key in link}
    return {**observations.pop(index), **identity, 'also_seen': observations}


def prune_missing(vault, prior, archived):
    """Remove absent evidence, leaving surviving citations for normal recovery."""
    sessions = vault / 'Raw/Sessions'
    absent = {}

    def missing(row):
        source = row.get('source_file')
        if not isinstance(source, str) or not source.strip():
            return False
        path = vault / source
        if path not in absent:
            if path.is_relative_to(vault) and path.relative_to(vault).as_posix().startswith(('Memory/', 'graphify-out/', '.silverbullet/')):
                return False
            try:
                direct_stat(vault, path)
                absent[path] = False
            except FileNotFoundError:
                # Compaction archives before unlinking. Wait for a frozen hash
                # if this capture disappeared after the current scan.
                absent[path] = True
                if (path.parent == sessions and path.name not in archived
                        and re.fullmatch(r'\d{4}-\d{2}-\d{2}T[\w.+-]+\.md', path.name)):
                    try:
                        direct_stat(vault, sessions / 'Archive.md')
                        absent[path] = False
                    except FileNotFoundError:
                        pass
        return absent[path]

    removed, touched = set(), set()
    for node in prior['nodes']:
        if not missing(node):
            continue
        if node.get('file_type') == 'document':
            removed.add(node['id'])
        else:
            # A concept needs no attribution; for other nodes the existing
            # strict recovery pass must find a surviving direct citation.
            touched.add(node['id'])
            node['source_file'] = None
            for key in ('source_location', 'capture_location', 'source_url'):
                node.pop(key, None)
    links = _edge_table(prior)
    kept = []
    citations = {}
    documents = {n['id']: vault / n['source_file'] for n in prior['nodes']
                 if n.get('file_type') == 'document' and n.get('source_file')}
    for link in links:
        if (link.get('source_file') and link.get('confidence') in ('INFERRED', 'EXTRACTED')
                and documents.get(link['source']) == vault / link['source_file']):
            citations.setdefault(link['target'], set()).add(link['source'])
        endpoints = {link['source'], link['target']}
        observations = [row for row in link.get('also_seen', []) if not missing(row)]
        if removed & endpoints or (missing(link) and not observations):
            touched.update(endpoints)
            continue
        if missing(link):
            link = promote_observation(link, observations)
        elif 'also_seen' in link:
            link['also_seen'] = observations
        kept.append(link)
    links[:] = kept
    supported = set()
    for container in (prior, prior.get('graph', {})):
        groups = container.get('hyperedges', [])
        for group in groups[:]:
            if missing(group) or not removed.isdisjoint(group.get('nodes', [])):
                touched.update(group.get('nodes', []))
                groups.remove(group)
            else:
                supported.update(group.get('nodes', []))
    # A legacy inference loses its only common witness when that document
    # disappears. Keep endpoints that still have independent evidence.
    def lost_witness(link):
        if link.get('source_file') or link.get('also_seen') or link.get('confidence') != 'INFERRED':
            return False
        shared = citations.get(link['source'], set()) & citations.get(link['target'], set())
        return shared and shared <= removed

    links[:] = [link for link in links if not lost_witness(link)]
    for link in links:
        supported.update((link['source'], link['target']))
    orphaned = touched - supported
    prior['nodes'] = [node for node in prior['nodes'] if node['id'] not in removed
                      and (node.get('source_file') or node['id'] not in orphaned)]
    return [path for path, gone in absent.items() if gone]


class ReviewBlock(ValueError):
    def __init__(self, reason, revisions, count=1):
        super().__init__('Vault recovery evidence blocked: ' + reason)
        self.count = count
        self.reason = reason
        self.revisions = revisions


def nearby(text, first, last):
    """Closest pair in either order, in original character coordinates."""
    left, right = (re.compile(re.escape(label), re.IGNORECASE) for label in (first, last))
    a, b = left.search(text), right.search(text)
    best = None
    while a and b:
        distance = abs(a.start() - b.start())
        if distance <= 1200 and (best is None or distance < best[0]):
            best = (distance, min(a.start(), b.start()), max(a.end(), b.end()))
            if not distance:
                break
        if a.start() < b.start():
            a = left.search(text, max(a.start() + 1, b.start() - 1200))
        else:
            b = right.search(text, max(b.start() + 1, a.start() - 1200))
    return best and best[1:]


def read_witness(vault, path, budget):
    """Open every component relative to its checked parent, never through links."""
    fd = os.open(vault, os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        for part in path.relative_to(vault).parts:
            child = os.open(part, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd)
            os.close(fd)
            fd = child
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            raise ValueError('unsafe Vault recovery evidence')
        with os.fdopen(fd, 'rb', closefd=False) as stream:
            return stream.read(budget + 1)
    finally:
        os.close(fd)


def recover_sources(prior, vault, choices, digest=None):
    """Use only independent, already attributed document evidence. Never chain repairs."""
    nodes = {node['id']: node for node in prior['nodes']}
    if len(nodes) != len(prior['nodes']):
        raise ValueError('ambiguous legacy node identity')
    links = _edge_table(prior)
    witnesses = {}
    citation_edges = set()
    malformed = set()
    for link in links:
        doc = nodes.get(link['source'])
        if not doc or doc.get('file_type') != 'document' or not doc.get('source_file'):
            continue
        if link.get('relation') not in ('references', 'cites', 'rationale_for', 'contains'):
            continue
        source = doc['source_file']
        path = vault / source
        if (not link.get('source_file') or vault / link['source_file'] != path
                or not path.is_relative_to(vault) or '..' in path.parts
                or link.get('confidence') not in ('EXTRACTED', 'INFERRED')):
            malformed.add(link['target'])
            continue
        citation_edges.add(id(link))
        citations = witnesses.setdefault(link['target'], {})
        if citations.get(doc['id']) != 'EXTRACTED':
            citations[doc['id']] = link['confidence']

    questions = []
    pause_dependencies = {}
    deferred = set()
    documents = {}
    revisions = {}
    remaining = 8 * 1024 * 1024

    def document(source):
        nonlocal remaining
        path = vault / source
        if path not in documents:
            revision = witness_revision(vault, path)
            if not revision:
                return None
            data = read_witness(vault, path, remaining)
            if witness_revision(vault, path) != revision:
                raise ValueError('Vault recovery evidence changed')
            revisions[str(path)] = revision
            remaining -= len(data)
            if remaining < 0:
                # Match the root's marker and preview bounds, overflowing file first.
                contributors = {}
                for name in reversed(revisions):
                    if len(contributors) == 64 or len(json.dumps(contributors)) + len(json.dumps(name)) > 16000:
                        break
                    contributors[name] = revisions[name]
                raise ReviewBlock('budget', contributors)
            try:
                text = data.decode('utf-8')
            except UnicodeDecodeError:
                raise ReviewBlock('unreadable', {str(path): revision}) from None
            if not text.strip():
                raise ReviewBlock('unreadable', {str(path): revision})
            documents[path] = text
            # Pin rejected candidates too: a new mention can reverse retirement.
            if digest is not None:
                digest.update(json.dumps([str(path), revision]).encode())
        return documents[path]

    def label(key):
        return (nodes[key].get('label') or key).strip()

    def restore(item, subject, citations, automatic=False):
        if not citations and malformed.intersection((item.get('id'), item.get('source'), item.get('target'))):
            return  # Inconsistent paths are not proof of a dangling record.
        first, last = subject[0], subject[-1]
        if not first or not last:
            return
        matches = {}
        rejected = {}
        excluded = False
        # A lower-priority note must not spend the read budget or block a
        # subject already supported by matching extracted citations.
        for confidence in ('EXTRACTED', 'INFERRED'):
            for key in sorted(key for key, rank in citations.items() if rank == confidence):
                source = nodes[key]['source_file']
                if not source.lower().endswith('.md'):
                    continue
                text = document(source)
                if text is None:
                    excluded = True
                    continue
                span = nearby(text, first, last)
                if span:
                    matches.setdefault(vault / source, (source, span))
                elif confidence == 'EXTRACTED':
                    path = str(vault / source)
                    rejected[path] = revisions[path]
            if matches:
                break
        if not matches:
            if excluded:
                raise MissingSources('Vault recovery evidence excluded', {'question': 1})
            deferred.add(id(item))
            return
        options = [source for source, _ in matches.values()]
        index = 0
        if not automatic or len(options) > 1:
            # A corrected higher-priority witness can displace an unsupported
            # fallback. Keep its revision private, never a selectable option.
            if confidence == 'INFERRED' and choices is None:
                pause_dependencies.update(rejected)
            if choices is not None:
                if len(questions) >= len(choices):
                    raise ValueError('incomplete Vault recovery')
                index = choices[len(questions)]
                if type(index) is not int or not 0 <= index < len(options):
                    raise ValueError('invalid Vault recovery choice')
            questions.append({'subject': subject, 'sources': options, 'spans': [span for _, span in matches.values()]})
        item['source_file'] = options[index]

    for key, node in nodes.items():
        # A legacy untyped record needs the same direct witness as a typed
        # record. Restore only attribution; never guess a type from its ID.
        if node.get('file_type') not in (None, 'document', 'code', 'rationale') or node.get('source_file') not in (None, ''):
            continue
        restore(node, [label(key)], witnesses.get(key, {}), automatic=True)
    for position, link in enumerate(links):
        if (link.get('source_file') not in (None, '') or link.get('confidence') != 'INFERRED'
                or link.get('relation') not in ('conceptually_related_to', 'rationale_for')):
            continue
        a, b = link['source'], link['target']
        if a == b or any(nodes[k].get('file_type') != 'concept' for k in (a, b)):
            continue
        # A saved observation already attributes this exact relation. Never
        # discard it just because the primary attribution is missing.
        observations = link.get('also_seen', [])
        if observations:
            for index, row in enumerate(observations):
                source = row.get('source_file')
                if not source or not (vault / source).is_relative_to(vault):
                    continue
                path = vault / source
                revision = witness_revision(vault, path)
                if revision:
                    if digest is not None:
                        digest.update(json.dumps([str(path), revision]).encode())
                    links[position] = promote_observation(link, observations, index)
                    break
            continue  # Without a verified observation, leave the audit failure intact.
        left, right = witnesses.get(a, {}), witnesses.get(b, {})
        shared = {doc: 'EXTRACTED' if 'EXTRACTED' in (left[doc], right[doc]) else 'INFERRED'
                  for doc in left.keys() & right.keys()}
        restore(link, [label(a), link['relation'], label(b)], shared)
    # No eligible document supports these broken legacy records. Do not
    # assign an attachment path or retain a dangling relationship.
    if deferred:
        removed = {n['id'] for n in prior['nodes'] if id(n) in deferred}
        # Only the rejected document citations themselves are safe to retire
        # with their target. Other incident evidence needs independent repair.
        for edge in links:
            if removed.intersection((edge['source'], edge['target'])):
                if id(edge) not in citation_edges or edge.get('also_seen') or edge['source'] in removed:
                    raise MissingSources('Independent incident link', {'edge': 1})
        for container in (prior, prior.get('graph', {})):
            if any(removed.intersection(g.get('nodes', [])) for g in container.get('hyperedges', [])):
                raise MissingSources('Independent incident group', {'hyperedge': 1})
        prior['nodes'] = [n for n in prior['nodes'] if id(n) not in deferred]
        links[:] = [e for e in links if id(e) not in deferred and e['target'] not in removed]
    audit_sources(prior)
    if choices is not None and len(questions) != len(choices):
        raise ValueError('unexpected Vault recovery choice')
    return questions, pause_dependencies


def read_prior(graph: Path, *, preview=False, recovery=None, audit_only=False, reconcile=None, deleted=None):
    if graph.name != "vault-graph.json" or graph.resolve() != graph or graph.is_symlink():
        raise ValueError("unsafe Vault graph path")
    if not graph.exists() and recovery is None:
        return {"nodes": [], "links": []}
    if not graph.is_file():
        raise ValueError("invalid Vault graph")
    raw = graph.read_bytes()
    prior = json.loads(raw)
    # Old stem-based exporters gave a lone dotfile an empty ID. Only migrate
    # an unreferenced, unambiguous document; never silently detach a relation.
    if preview or recovery is not None or not audit_only:
        blank = [node for node in prior['nodes'] if node.get('id') == '']
        if len(blank) == 1:
            node = blank[0]
            source = node.get('source_file')
            if (node.get('file_type') == 'document' and isinstance(source, str)
                    and Path(source).name.startswith('.') and Path(source).name == node.get('label')):
                key = 'document_' + hashlib.sha256(source.encode()).hexdigest()
                if any(other.get('id') == key for other in prior['nodes']):
                    raise ValueError('conflicting legacy document identity')
                node['id'] = key
    if reconcile is not None:
        relocate_captures(graph.parent.parent, prior, reconcile)
        missing = prune_missing(graph.parent.parent, prior, reconcile)
        if deleted is not None:
            deleted.extend(missing)
    try:
        audit_sources(prior)
    except MissingSources as error:
        digest = hashlib.sha256(raw)
        if not preview and not (isinstance(recovery, dict) and isinstance(recovery.get('choices'), list)):
            raise
        try:
            questions, dependencies = recover_sources(prior, graph.parent.parent, None if preview else recovery['choices'], digest)
        except MissingSources as failure:
            if 'question' in failure.counts:
                raise
            raise error from None
        if preview:
            packet = {'digest': digest.hexdigest(), 'questions': questions}
            if dependencies:
                selected = {str(graph.parent.parent / src) for q in questions for src in q['sources']}
                if len(selected | dependencies.keys()) > 64:
                    raise ReviewBlock('budget', {}, len(questions))
                packet['pauseDependencies'] = {k: v for k, v in dependencies.items() if k not in selected}
            result = json.dumps(packet, separators=(',', ':'))
            if len(result) >= 16_384:  # ASCII JSON plus LF must fit the helper's pipe.
                raise ReviewBlock('budget', {}, len(questions))
            print(result)
        else:
            if recovery.get('digest') != digest.hexdigest():
                raise ValueError('Vault recovery evidence changed')
            verify_review(graph.parent.parent, questions, recovery.get('revisions', {}))
    else:
        if recovery is not None:
            raise ValueError('saved Vault graph changed since recovery review')
    return prior


def _attributions(vault, blob):
    """Count complete associations, including which record owns each observation."""
    for node in blob["nodes"]:
        kind = node.get("file_type")
        yield "node", node["id"], kind, None if _sourceless_concept(node) else _source_key(vault, node)
    for edge in _edge_table(blob):
        owner = edge_evidence_key(edge, vault)
        yield "edge", owner
        for observation in edge.get("also_seen", []):
            yield "observation", owner, _observation_key(vault, observation)
    for slot, container in (("hyperedge", blob), ("graph.hyperedge", blob.get("graph", {}))):
        for group in container.get("hyperedges", []):
            yield slot, _group_key(group), _source_key(vault, group)


def _cumulative_evidence(vault, prior, extraction):
    # Only the canonical arrays have passed the caller's frozen-source checks.
    # Export-only fields must not introduce their own source authority.
    if ("links" in extraction or "graph" in extraction
            or any("also_seen" in edge for edge in extraction.get("edges", []))):
        raise ValueError("unexpected graph export evidence in extraction")
    _document_sources(vault, prior["nodes"], extraction)
    groups = {}
    for container in (extraction, prior, prior.get("graph", {})):
        for group in container.get("hyperedges", []):
            groups.setdefault((*_group_key(group), *_source_key(vault, group)), group)
    hyperedges = list(groups.values())
    # New node records win as a unit. Retain complete saved relationship
    # records (including secondary observations) for duplicate evidence keys.
    evidence = merge_node_link_evidence({
        "directed": True, "multigraph": False,
        "nodes": extraction["nodes"], "links": _edge_table(prior),
        "hyperedges": hyperedges,
        "graph": {**prior.get("graph", {}), "hyperedges": hyperedges},
    }, {"nodes": prior["nodes"], "edges": extraction["edges"]}, vault=vault)
    ids = {node["id"] for node in evidence["nodes"]}
    for edge in evidence["links"]:
        if edge["source"] not in ids or edge["target"] not in ids:
            raise ValueError("unresolved Vault edge endpoint")
    for group in hyperedges:
        if not group["nodes"] or not ids.issuperset(group["nodes"]):
            raise ValueError("unresolved Vault hyperedge member")
    return evidence


def relocate_captures(vault, prior, archived):
    """Use the compactor's verified entry index, never Markdown substring matches."""
    sessions = vault / 'Raw' / 'Sessions'
    archive = sessions / 'Archive.md'
    if not isinstance(archived, dict):
        raise ValueError('invalid frozen capture map')
    if not archived:
        return
    if archive.resolve() != archive or not archive.is_file():
        raise ValueError('unsafe or missing session archive')

    def records():
        yield from prior['nodes']
        for link in _edge_table(prior):
            yield link
            yield from link.get('also_seen', [])
        for container in (prior, prior.get('graph', {})):
            yield from container.get('hyperedges', [])

    hot = {p.name for p in sessions.iterdir()}
    candidates = []
    for item in records():
        source = item.get('source_file') or ''
        if 'Raw/Sessions/' not in source:
            continue
        path = vault / source
        if path.parent == sessions and path.name in archived and path.name not in hot:
            candidates.append((item, path.name))
    # The same parser is shipped in the image and used by the deletion gate.
    compactor = Path('/opt/codeflare/scripts/compact-session-captures.mjs')
    if not compactor.is_file():
        compactor = next(root / 'scripts/compact-session-captures.mjs' for root in Path(__file__).parents
                         if (root / 'scripts/compact-session-captures.mjs').is_file())
    result = subprocess.run(['node', '--input-type=module', '-e', '''
        import {readFileSync} from 'node:fs';
        const {parseSessionArchive} = await import(process.argv[1]);
        const entries = parseSessionArchive(readFileSync(0));
        process.stdout.write(JSON.stringify(Object.fromEntries(entries.map(c => [c.filename, c.sha256]))));
    ''', compactor.as_uri()], input=archive.read_bytes(), capture_output=True, timeout=30, check=True)
    verified = json.loads(result.stdout)
    # The receipt binds every frozen candidate. An absent entry is a deletion,
    # not a move; an existing entry with conflicting bytes is unsafe.
    if any(
            not isinstance(digest, str) or (name in verified and verified[name] != digest)
            for name, digest in archived.items()):
        raise ValueError('archive does not match frozen capture hashes')
    for item, name in candidates:
        if name in verified:
            if item.get('source_location') is not None:
                item['capture_location'] = item['source_location']
            item['source_file'] = str(archive)
            item['source_location'] = 'archive:' + name


def merge_semantic(extraction: dict[str, Any], graph: Path) -> None:
    """The extraction caller holds the writer lock through atomic publication."""
    archived = extraction.get('archived', {})
    reconcile = archived if extraction.get('reconcile') is True else None
    deleted = []
    prior = read_prior(graph, recovery=extraction.get('recovery'), reconcile=reconcile, deleted=deleted)
    if not extraction.get("nodes") and not ((reconcile is not None or archived) and not extraction.get('edges') and not extraction.get('hyperedges')):
        raise ValueError("empty semantic extraction")
    import networkx as nx
    from graphify.cluster import cluster
    from graphify.export import to_json

    audit_sources(extraction)
    vault = graph.parent.parent
    if reconcile is None:
        relocate_captures(vault, prior, archived)
    evidence = _cumulative_evidence(vault, prior, extraction)
    expected = Counter(_attributions(vault, evidence))
    # NetworkX may collapse different relations on one pair for clustering.
    # Graphify's original_links export preserves the authoritative rows instead.
    topology = nx.node_link_graph(evidence, edges="links")
    communities = cluster(topology) if topology.number_of_nodes() else {}
    # Export into a private directory on the destination filesystem. No
    # partial output is ever visible to a reader or to the next retry.
    graph.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=graph.parent) as temp:
        staged = Path(temp) / graph.name
        to_json(topology, communities, str(staged), original_links=evidence["links"])
        persisted = json.loads(staged.read_text(encoding="utf-8"))
        if Counter(_attributions(vault, persisted)) != expected:
            raise ValueError("incomplete or misattributed Vault evidence after graph export")
        audit_sources(persisted)
        if extraction.get('recovery') is not None:
            # Clustering can take seconds. Recheck the reviewed inputs at the
            # publication boundary too; a stale work chunk must never commit.
            read_prior(graph, recovery=extraction['recovery'], reconcile=reconcile)
        for path in deleted:
            try:
                direct_stat(vault, path)
            except FileNotFoundError:
                continue
            raise ValueError('Vault source restored during merge')
        os.replace(staged, graph)


def main() -> None:
    parser = argparse.ArgumentParser()
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--recovery-options", action="store_true", help="preview supported legacy repairs without writing")
    modes.add_argument("--audit", action="store_true", help="check saved sources without writing or loading Graphify")
    parser.add_argument("--reconcile", action="store_true", help="preview pruning with frozen archive candidates on stdin")
    parser.add_argument("chunk", type=Path, nargs="?")
    parser.add_argument("vault_graph", type=Path)
    args = parser.parse_args()
    if args.audit or args.recovery_options:
        if args.chunk is not None:
            parser.error("--audit takes only the Vault graph path")
        try:
            archived = json.load(sys.stdin) if args.recovery_options and args.reconcile else None
            read_prior(args.vault_graph, preview=args.recovery_options, audit_only=args.audit, reconcile=archived)
        except ReviewBlock as error:
            print(json.dumps({'code': 'vault_recovery_blocked', 'reason': error.reason,
                              'revisions': error.revisions, 'counts': {'question': error.count}}))
            raise SystemExit(str(error)) from None
        except MissingSources as error:
            if args.recovery_options:
                print(json.dumps({'code': 'vault_graph_missing_sources', 'counts': error.counts}))
            raise SystemExit(str(error)) from None
        except (OSError, KeyError, TypeError, AttributeError, ValueError, RuntimeError):
            raise SystemExit("Unreadable, unsafe or malformed Vault graph") from None
        return
    if args.chunk is None:
        parser.error("merge requires a chunk and the canonical Vault graph")
    merge_semantic(json.loads(args.chunk.read_text(encoding="utf-8")), args.vault_graph)


if __name__ == "__main__":
    main()
