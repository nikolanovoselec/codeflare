#!/usr/bin/env python3
"""merge-vault-graph.py - REQ-MEM-009 cumulative vault-graph merge.

Only a complete semantic extraction updates the canonical Vault graph.
Called inside a flock-guarded shell so concurrent vault writers cannot
interleave with the load+merge+persist critical section.
"""

from __future__ import annotations

import argparse
import json
import os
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


def _source_key(item):
    source = item.get("source_file")
    if isinstance(source, str) and Path(source).name == "Archive.md":
        return source, item.get("source_location")
    return (source,)


def _relation_key(item):
    return item.get("source"), item.get("target"), item.get("relation")


def edge_evidence_key(item: dict[str, Any]) -> tuple[Any, ...]:
    """Keep normal edge identity stable and distinguish archived captures."""
    return (*_relation_key(item), *_source_key(item))


def dedupe_node_link_edges(blob: dict[str, Any]) -> dict[str, Any]:
    """Return node-link JSON with one edge per semantic evidence identity."""
    unique: dict[tuple[Any, ...], dict[str, Any]] = {}
    for item in node_link_edges(blob):
        unique.setdefault(edge_evidence_key(item), item)
    edge_key = "links" if "links" in blob or "edges" not in blob else "edges"
    return {**blob, edge_key: list(unique.values())}


def merge_node_link_evidence(
    persisted: dict[str, Any], *evidence_blobs: dict[str, Any]
) -> dict[str, Any]:
    """Restore unique nodes and edge evidence after simple graph composition."""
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
    return dedupe_node_link_edges(merged)


def _document_sources(vault: Path, *batches) -> dict[str, Path]:
    """Reserve document IDs across the saved graph and the entire incoming chunk."""
    identities = {}
    for nodes in batches:
        for node in nodes:
            key = node.get("id")
            if not isinstance(key, str) or not key.strip():
                raise ValueError("invalid node identity")
            path = None
            if node.get("file_type") == "document":
                source = node.get("source_file")
                if not isinstance(source, str) or not source.strip():
                    raise ValueError("invalid document evidence")
                # Absolute Pi and relative Claude names identify the same Vault
                # file. A literal backslash is a filename character on POSIX.
                path = vault / source
            if identities.setdefault(key, path) != path:
                raise ValueError("conflicting document identity")
    return {key: path for key, path in identities.items() if path is not None}


def _source_records(blob, *, canonical_only=False):
    """Only top-level extraction records establish new source authority.

    Graphify's export aliases and secondary observations must match that
    evidence or the saved graph, never authorize themselves.
    """
    for node in blob.get("nodes", []):
        yield ("node", node["id"], node.get("file_type")), node
    for field in (("edges",) if canonical_only else ("edges", "links")):
        for edge in blob.get(field, []):
            identity = ("edge", *_relation_key(edge))
            yield identity, edge
            if not canonical_only:
                for observation in edge.get("also_seen", []):
                    yield identity, observation
    for container in ((blob,) if canonical_only else (blob, blob.get("graph", {}))):
        for group in container.get("hyperedges", []):
            yield ("hyperedge", group["id"], group["relation"], frozenset(group["nodes"])), group


def _attributions(vault, records):
    for identity, item in records:
        source, *location = _source_key(item)
        if identity[0] == "node" and identity[2] in ("concept", None) and source in (None, ""):
            # Graphify turns null concept sources into empty strings. Preserve
            # untyped legacy nodes only if already present with that identity.
            yield identity, None
        elif isinstance(source, str) and source.strip():
            yield identity, vault / source, *location
        else:
            raise ValueError("missing Vault evidence source")


def _protect_sources(extraction, prior):
    # Graphify interprets backslashes as Windows separators, including on
    # edges it copies. Escape before conversion, never infer from a slash.
    names = {item.get("source_file") for _, item in _source_records(extraction)}
    literal = {name for name in names if name and "\\" in name}
    if not literal:
        return {}
    names.update(item.get("source_file") for _, item in _source_records(prior))
    marker = "%5C"
    while any(name and marker in name for name in names):
        marker = "%25" + marker
    escaped = {name: name.replace("\\", marker) for name in literal}
    for _, item in _source_records(extraction):
        name = item.get("source_file")
        if name in escaped:
            item["source_file"] = escaped[name]
    return {alias: name for name, alias in escaped.items()}


def merge_semantic(extraction: dict[str, Any], graph: Path) -> None:
    """The extraction caller holds the writer lock through atomic publication."""
    if graph.resolve() != graph or graph.is_symlink():
        raise ValueError("unsafe Vault graph path")
    if not extraction.get("nodes"):
        raise ValueError("empty semantic extraction")
    import networkx as nx
    from graphify.build import build_from_json
    from graphify.cluster import cluster
    from graphify.export import to_json

    graph_prior = nx.DiGraph()
    prior_blob: dict[str, Any] = {"nodes": [], "links": []}
    if graph.exists():
        if not graph.is_file():
            raise ValueError("invalid Vault graph")
        prior_blob = json.loads(graph.read_text(encoding="utf-8"))
        edge_key = "links" if "links" in prior_blob else "edges"
        graph_prior = nx.node_link_graph(prior_blob, edges=edge_key)

    # Freeze coverage before Graphify normalizes paths or coalesces nodes.
    vault = graph.parent.parent
    documents = _document_sources(vault, prior_blob["nodes"], extraction["nodes"])
    allowed = set(_attributions(vault, _source_records(prior_blob)))
    allowed.update(_attributions(vault, _source_records(extraction, canonical_only=True)))
    aliases = _protect_sources(extraction, prior_blob)
    graph_new = build_from_json(extraction)

    if not graph_prior.is_directed():
        graph_prior = graph_prior.to_directed()
    if not graph_new.is_directed():
        graph_new = graph_new.to_directed()

    graph_merged = nx.compose(graph_prior, graph_new)
    communities = cluster(graph_merged) if graph_merged.number_of_nodes() else {}
    # Export into a private directory on the destination filesystem. No
    # partial output is ever visible to a reader or to the next retry.
    graph.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=graph.parent) as temp:
        staged = Path(temp) / graph.name
        to_json(graph_merged, communities, str(staged))
        persisted = json.loads(staged.read_text(encoding="utf-8"))
        # Check both export and the in-place conversion before the evidence
        # fold can hide a damaged record behind an intact duplicate.
        for blob in (persisted, extraction):
            if aliases:
                for _, item in _source_records(blob):
                    name = item.get("source_file")
                    if name in aliases:
                        item["source_file"] = aliases[name]
            if any(key not in allowed for key in _attributions(vault, _source_records(blob))):
                raise ValueError("misattributed Vault evidence after graph conversion")
        normalized = merge_node_link_evidence(persisted, prior_blob, extraction)
        if _document_sources(vault, normalized["nodes"]) != documents:
            raise ValueError("incomplete staged document evidence")
        staged.write_text(json.dumps(normalized, ensure_ascii=False) + "\n", encoding="utf-8")
        os.replace(staged, graph)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("chunk", type=Path)
    parser.add_argument("vault_graph", type=Path)
    args = parser.parse_args()
    if args.vault_graph.name != "vault-graph.json":
        parser.error("expected the canonical Vault graph")
    merge_semantic(json.loads(args.chunk.read_text(encoding="utf-8")), args.vault_graph)


if __name__ == "__main__":
    main()
