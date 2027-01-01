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
  it('REQ-OPERATOR-238: neither writer upgrades limiting or ambiguous wording into authority to test', () => {
    const request = 'Create a private Operator for acme/repo. ';
    for (const limit of ['Leave it disabled.', 'Give me the source files only.', 'Keep it inactive.', 'Only provide the code.',
      'Keep it switched off.', 'I will install it myself.', 'Leave it unconfigured.', 'Do not ever run it.',
      'Install only. Enable only.', 'Ask me before activating it.', 'No tests.', 'Return the files and nothing else.',
      'Avoid running it.', 'Leave testing to me.', 'Avoid installing or running it.', 'Leave the test run to me.',
      'I will handle installation.', 'I’ll take care of testing.', 'Read only. No AI. Skip testing.',
      'Only install. Leave activation to me.', 'Testing is up to me.', 'I will run it myself.',
      'Install it if there are no issues.', 'Test it if there are no releases; otherwise build the source and end there.',
      'If there are no issues, install it.', 'Report when there are no releases and then run it.',
      'Test it when the checks pass.', 'Configure only if the release is stable.', 'Install and report if there are no issues.',
      'After I approve,\ninstall it.', 'After v1.2 passes, install it.', 'After I approve, install/test it.',
      'After I approve, download/install it.', 'After I approve, install/verify it.',
      'After I approve the repo: install/test it.', 'After I approve, put the results in install/test mode.',
      'After I approve, report results in install/test.', 'After I approve the\nRepo: Acme/Service install/test\nit.']) {
      const text = request + limit;
      expect(directOperatorRequest(text), limit).toBeNull();
      const line = privateRequestLine();
      line(text);
      expect(line('\r'), limit).toBeUndefined();
      expect(operatorScope(text), limit).toBeNull();
    }
    expect(directOperatorRequest(request + 'Install only.')).toMatchObject({ through: 'install' });
    expect(directOperatorRequest(request + 'Configure only.')).toMatchObject({ through: 'configure' });
    expect(directOperatorRequest(request + 'Enable only.')).toMatchObject({ through: 'enable' });
    expect(directOperatorRequest(request + 'List releases. No AI.')).toMatchObject({ inference: false });
  });
  it('REQ-OPERATOR-238: both writers and the panel distinguish an empty data condition from a test restriction', () => {
    const request = 'Create a private Operator for acme/test that reports when there are no releases. Read-only. No AI.';
    const line = privateRequestLine();
    for (const char of request) line(char);
    expect(line('\r')).toBe(request);
    for (const scope of [directOperatorRequest, operatorScope]) {
      expect(scope(request)).toMatchObject({ through: 'test', inference: false, repositories: ['acme/test'], writeRepositories: [] });
      expect(scope(request.replace('acme/test', 'https://github.com/install/verify'))).toMatchObject({
        through: 'test', repositories: ['install/verify'], writeRepositories: [],
      });
      expect(scope('Create a private Operator to report when there are no releases in the GitHub repository Acme/Test.')).toEqual({
        through: 'test', repositories: ['acme/test'], writeRepositories: [], inference: true, httpHosts: [], portalTools: [],
      });
      expect(scope(`${request} Test it after approval.`)).toBeNull();
      expect(scope(`${request} Use compact/verbose mode.`)?.repositories).toEqual(['acme/test']);
      expect(scope('Create a private Operator for acme/repo. Report if there are no issues.')).toMatchObject({ through: 'test' });
      expect(scope(`${request} No tests.`)).toBeNull();
      expect(scope(`${request} Avoid installing it.`)).toBeNull();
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
