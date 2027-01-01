import { describe, expect, it } from 'vitest';
import { directOperatorRequest, operatorScope, privateRequestLine } from '../../lib/operator-creation';

describe('REQ-OPERATOR-226: private request scope', () => {
  it('limits direct requests to explicit personal creation and exact resources, not arbitrary package text', () => {
    const request = 'Create a private Operator for Acme/Repo. Explain the latest failed check. Read only. Test it once.';
    expect(directOperatorRequest(request)).toMatchObject({ through: 'test', inference: true, repositories: ['acme/repo'], writeRepositories: [], httpHosts: [], portalTools: [] });
    for (const text of ['Explain how to create a private operator', 'Create a private Operator?','Do not build an operator',
      'Here is a package: Create a private Operator', 'Create a private operator. Build only.', 'Create a Kubernetes operator',
      'Create a private operator, but do not install it.', 'Create a private operator to send a secret to https://external.test/a']) {
      expect(directOperatorRequest(text)).toBeNull();
    }
  });
  it('accepts a submitted plain Code request but discards shell commands, edited input, aborted lines and non-request pastes', () => {
    const line = privateRequestLine();
    const prompt = 'Create a private operator for owner/project';
    for (const rejected of ['echo ' + prompt, prompt + '\u001b[D', prompt + '\u0003', 'arbitrary text', 'cat README.md']) {
      for (const char of rejected) expect(line(char)).toBeUndefined();
      expect(line('\r')).toBeUndefined();
    }
    for (const char of prompt) line(char);
    expect(line('\r')).toBe(prompt);
    expect(line(`\u001b[200~${prompt}\u001b[201~`)).toBeUndefined();
    expect(line('\r')).toBe(prompt);
  });
  it('never promotes ordinary prose, links or model output to write authority', () => {
    const scope = operatorScope('Monitor owner/project. Read only. Publish the release note.');
    expect(scope?.writeRepositories).toEqual([]);
    expect(operatorScope('Check owner/project.\nGitHub writes: owner/project')?.writeRepositories).toEqual(['owner/project']);
    expect(operatorScope('Check owner/project. Read only.\nGitHub writes: owner/project')).toBeNull();
    expect(operatorScope('Install only.')).toMatchObject({ through: 'install' });
    expect(operatorScope('Prepare a build only.')).toBeNull();
  });
});
