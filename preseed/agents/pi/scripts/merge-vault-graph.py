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
from collections import Counter
import json
import os
import re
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


def _document_sources(vault: Path, *batches) -> None:
    """Reserve document IDs across the saved graph and the entire incoming chunk."""
    identities = {}
    for nodes in batches:
        for node in nodes:
            key = node.get("id")
            if not isinstance(key, str) or not key.strip():
                raise ValueError("invalid node identity")
            identity = _source_key(vault, node) if node.get("file_type") == "document" else None
            if identities.setdefault(key, identity) != identity:
                raise ValueError("conflicting document identity")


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
        raise MissingSources(f"Missing Vault evidence source: {summary}")


def read_prior(graph: Path):
    if graph.name != "vault-graph.json" or graph.resolve() != graph or graph.is_symlink():
        raise ValueError("unsafe Vault graph path")
    if not graph.exists():
        return {"nodes": [], "links": []}
    if not graph.is_file():
        raise ValueError("invalid Vault graph")
    prior = json.loads(graph.read_text(encoding="utf-8"))
    audit_sources(prior)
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
    _document_sources(vault, prior["nodes"], extraction["nodes"])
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


def merge_semantic(extraction: dict[str, Any], graph: Path) -> None:
    """The extraction caller holds the writer lock through atomic publication."""
    prior = read_prior(graph)  # Recheck under the writer lock, even after preflight.
    if not extraction.get("nodes"):
        raise ValueError("empty semantic extraction")
    import networkx as nx
    from graphify.cluster import cluster
    from graphify.export import to_json

    audit_sources(extraction)
    vault = graph.parent.parent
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
        os.replace(staged, graph)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--audit", action="store_true", help="check saved sources without writing or loading Graphify")
    parser.add_argument("chunk", type=Path, nargs="?")
    parser.add_argument("vault_graph", type=Path)
    args = parser.parse_args()
    if args.audit:
        if args.chunk is not None:
            parser.error("--audit takes only the Vault graph path")
        try:
            read_prior(args.vault_graph)
        except MissingSources as error:
            raise SystemExit(str(error)) from None
        except (OSError, KeyError, TypeError, AttributeError, ValueError, RuntimeError):
            raise SystemExit("Unreadable, unsafe or malformed Vault graph") from None
        return
    if args.chunk is None:
        parser.error("merge requires a chunk and the canonical Vault graph")
    merge_semantic(json.loads(args.chunk.read_text(encoding="utf-8")), args.vault_graph)


if __name__ == "__main__":
    main()
