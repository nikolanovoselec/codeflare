"""Read-only Graphify scope shared by native Pi and Claude MCP queries."""

from contextlib import contextmanager
import os
import signal
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from time import monotonic


def _source(path: Path) -> bool:
    return path.is_file() and path.resolve() == path


@contextmanager
def query_graph(repo: Path | None, vault: Path, *, deadline: float | None = None):
    """Use a single source directly or join exactly two for this request only."""
    knowledge = vault / 'graphify-out/vault-graph.json'
    project = repo / 'graphify-out/graph.json' if repo else None
    if not project or not (repo / '.git').exists() or repo == vault or not _source(project):
        yield knowledge if _source(knowledge) else None
    elif not _source(knowledge):
        yield project
    else:
        # Upstream prefixes source IDs and reconnects shared concepts. Do not
        # publish either input, write a manifest, or reuse a previous checkout.
        with TemporaryDirectory(prefix='graphify-query-') as scratch:
            view = Path(scratch) / 'graph.json'
            subprocess.run(
                [sys.executable, '-I', '-m', 'graphify', 'merge-graphs', knowledge, project, '--out', view],
                cwd=scratch, check=True, stdout=subprocess.DEVNULL, stdin=subprocess.DEVNULL,
                env={**os.environ, 'GRAPHIFY_NO_AUTO_REFRESH': '1', 'GRAPHIFY_NO_TIPS': '1'},
                timeout=60 if deadline is None else max(0, deadline - monotonic()),
            )
            yield view


def _cancel(signum, _frame):
    # Raising through subprocess.run kills and waits for its child, then
    # unwinds TemporaryDirectory. A default SIGTERM does neither.
    raise SystemExit(128 + signum)


if __name__ == '__main__':
    signal.signal(signal.SIGTERM, _cancel)
    deadline = monotonic() + 60
    repo, command, *args = sys.argv[1:]
    if command not in ('query', 'path', 'explain') or '--graph' in args:
        sys.exit('Expected a read-only Graphify query.')
    with query_graph(Path(repo), Path.home() / 'Vault', deadline=deadline) as graph:
        if not graph:
            sys.exit('No graph available for this query.')
        sys.exit(subprocess.run([sys.executable, '-I', '-m', 'graphify', command, *args, '--graph', graph],
                                stdin=subprocess.DEVNULL, timeout=max(0, deadline - monotonic())).returncode)
