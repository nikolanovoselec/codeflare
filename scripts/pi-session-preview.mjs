// Pi 1.12.0 only. Apply through the existing whole-file admission and staging
// for both distributions. Remove when stock Pi passes session-preview.test.mjs.
// Related: earendil-works/pi#12837. A trimmed branch can start with an absent
// parent: reuse its selection only for the exact same append-only journal,
// length and leaf. Never assume that the parent will stay absent after a write.
const activeBranch = `
    #branches = new WeakMap();
    #activeBranch() {
        const journal = this.fileEntries;
        const leaf = this.leafId;
        if (leaf !== null && (!leaf || !this.byId.has(leaf))) return undefined;
        let branch = this.#branches.get(journal);
        if (!branch || branch.leaf !== leaf || branch.length !== journal.length) {
            branch = { leaf, length: journal.length, path: buildSessionPath([], leaf, this.byId) };
            this.#branches.set(journal, branch);
        }
        return branch;
    }
    #activeSelection() {
        const branch = this.#activeBranch();
        if (!branch) return undefined;
        return branch.selection ??= {
            entries: selectPiContext(branch.path),
            ...getSessionContextSettings(branch.path),
        };
    }
    getBranch(fromId) {
        if (fromId === undefined) {
            const branch = this.#activeBranch();
            if (branch) return branch.path.slice();
        }
`;

// Keep Pi's original context selection and projection code. Only the inputs
// are shared, never the mutable arrays, model object or projected messages.
export function sessionHistoryEdits(bundle) {
  const args = bundle ? 'this.getEntries(),this.leafId,this.byId' : 'this.getEntries(), this.leafId, this.byId';
  const branch = bundle ? 'let path11=[]' : 'const path = [];';
  const path = bundle ? 'path11' : 'path';
  return [
    [bundle ? 'let path11=buildSessionPath(entries,leafId,byId),compaction=null;'
      : 'const path = buildSessionPath(entries, leafId, byId);\n    let compaction = null;',
    `return selectPiContext(buildSessionPath(entries, leafId, byId));\n}\nfunction selectPiContext(${path}) {\n    let compaction = null;`],
    [bundle ? 'contextEntries=buildContextEntries(entries,leafId,byId),edits=new Map;'
      : 'const contextEntries = buildContextEntries(entries, leafId, byId);\n    const edits = new Map();',
    `${bundle ? '' : 'const '}contextEntries = selectPiContext(${path});
    return projectPiContext(contextEntries, thinkingLevel, model);
}
function projectPiContext(contextEntries, thinkingLevel, model) {
    const edits = new Map();`],
    [bundle ? `getBranch(fromId){${branch}` : `getBranch(fromId) {\n        ${branch}`, `${activeBranch}        ${branch}`],
    [`return buildContextEntries(${args})`,
      `return this.#activeSelection()?.entries.slice() ?? buildContextEntries(${args})`],
    [`return buildSessionProjection(${args})`,
      `const selected = this.#activeSelection();
        return selected ? projectPiContext(selected.entries, selected.thinkingLevel, selected.model && { ...selected.model })
            : buildSessionProjection(${args})`],
  ];
}

// A real proposal still needs an isolated preview manager. With no proposal,
// re-read the current leaf on every callback: handlers can append or branch,
// and pending messages and continuation decisions must stay live.
export const boundaryPreviewEdit = [
  'this._createBoundaryPreviewManager(drafts).buildSessionProjection()',
  `(() => {
        const manager = this.sessionManager;
        const leaf = manager.getLeafId();
        if (Array.isArray(drafts) && drafts.length === 0 && manager.getHeader()
            && (leaf === null || (leaf && manager.getEntry(leaf)))) return manager;
        return this._createBoundaryPreviewManager(drafts);
    })().buildSessionProjection()`,
];
