#!/usr/bin/env python3
"""Bind the Vault and selected checkout only for an explicit Graphify MCP tool call."""

import importlib.util
import os
from contextvars import ContextVar
from functools import cache
from pathlib import Path
from time import monotonic

if __name__ == "__main__":
    os.setpriority(os.PRIO_PROCESS, 0, 19)
    os.environ["GRAPHIFY_QUERY_LOG_DISABLE"] = "1"
    os.environ["GRAPHIFY_NO_AUTO_REFRESH"] = "1"

import graphify.serve as gs
import networkx as nx
from anyio.from_thread import check_cancelled

SENTINEL_PATH = Path(os.environ.get(
    "GRAPHIFY_SENTINEL", Path.home() / ".cache/codeflare-hooks/graphify-active-cwd"
))
VAULT = Path.home() / "Vault"


def _checkout(start: Path) -> Path | None:
    if not start.is_absolute() or not start.is_dir():
        return None
    start = start.resolve()
    for directory in (start, *start.parents):
        git = directory / ".git"
        if git.is_dir() or git.is_file():
            return directory
    return None


def _resolve_active(project_path: str | None) -> Path | None:
    # An explicit target is request-local. Never fall through from a missing
    # or graphless target to the last graph loaded or a different checkout.
    start = Path(project_path) if project_path else Path.cwd()
    if not start.is_absolute() or start.resolve().is_relative_to(VAULT):
        return None
    if not project_path:
        # Claude's long-lived MCP cwd cannot follow later cd/edit operations.
        try:
            with SENTINEL_PATH.open() as hint:
                repo = _checkout(Path(hint.readline().rstrip("\n")))
                if repo and not repo.is_relative_to(VAULT):
                    return repo
        except FileNotFoundError:
            pass
    return _checkout(start)


@cache
def _query_helper():
    # Only import the image-owned helper, never a module from the checkout.
    spec = importlib.util.spec_from_file_location("query_graph", "/opt/codeflare/scripts/query_graph.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.query_graph


_original_load = gs._GraphContextCache.load
_original_build = gs._build_server
_tool_context = ContextVar("graphify_tool_context", default=None)


def _load_active_context(self, _resolved_path: str, *, pinned: bool = False):
    load = _tool_context.get()
    if load is None:
        # Upstream probes its default context while constructing the server.
        # Report it missing without touching the hint, workspace or graphs.
        raise FileNotFoundError("Use a Graphify tool to load the graph")
    return load(self)


async def _call_tool(request, call_next, arguments):
    deadline = monotonic() + 60

    # Upstream warms in an AnyIO worker, then selects synchronously. Context
    # propagation shares one lazy result across both loads, never across calls.
    @cache
    def load(contexts):
        repo = _resolve_active((arguments or {}).get("project_path"))
        query_graph = _query_helper()
        with query_graph(repo, VAULT, deadline=deadline, check_cancelled=check_cancelled) as path:
            if path is None:
                return nx.DiGraph(), {}
            # Load before temporary output is removed. Do not retain a distinct
            # large LRU entry per temporary filename in the persistent server.
            if repo and path != repo / "graphify-out/graph.json" and path != VAULT / "graphify-out/vault-graph.json":
                contexts = gs._GraphContextCache(1)
            return _original_load(contexts, str(path), pinned=False)

    token = _tool_context.set(load)
    try:
        return await call_next(request)
    finally:
        _tool_context.reset(token)


async def _middleware(ctx, call_next):
    if ctx.method == "tools/call":
        return await _call_tool(ctx, call_next, (ctx.params or {}).get("arguments"))
    return await call_next(ctx)


def _build_server(graph_path):
    server = _original_build(graph_path)
    if hasattr(server, "middleware"):  # MCP 2.x
        server.middleware.append(_middleware)
    else:  # MCP 1.x uses type-keyed handlers.
        from mcp.types import CallToolRequest
        handler = server.request_handlers[CallToolRequest]
        server.request_handlers[CallToolRequest] = lambda req: _call_tool(req, handler, req.params.arguments)
    return server


if __name__ == "__main__":
    gs._GraphContextCache.load = _load_active_context
    gs._build_server = _build_server
    # Upstream resolves its nominal path at construction. Do not point that
    # eager probe at any checkout output; actual tool loads resolve dynamically.
    gs.serve("/dev/null")
