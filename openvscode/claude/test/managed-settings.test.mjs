import assert from "node:assert/strict";
import { test } from "vitest";

import {
  MANAGED_OPENVSCODE_SETTING_KEYS,
  buildBaseOpenVscodeSettings,
  buildManagedSettings,
  buildOpenVscodeSettings,
  buildPiOpenVscodeSettings,
  buildUnsupportedOpenVscodeSettings,
} from "../managed-settings.mjs";

const EXPECTED_TERMINAL_PROFILES = {
  bash: null,
  Bash: {
    path: "/bin/bash",
    args: ["-l"],
    env: { MANUAL_TAB: "1" },
  },
  "Codeflare Session Agent": {
    path: "/bin/bash",
    args: ["-l"],
    env: { CODEFLARE_IDE_SESSION_AGENT: "1" },
  },
};

const EXPECTED_TERMINAL_SETTINGS = {
  "terminal.integrated.defaultProfile.linux": "Bash",
  "terminal.integrated.profiles.linux": EXPECTED_TERMINAL_PROFILES,
};

test("REQ-IDE-007 AC3: Claude uses unrestricted mode without permission hooks", () => {
  const settings = buildManagedSettings();

  assert.deepEqual(settings.permissions, { defaultMode: "bypassPermissions" });
  assert.equal(settings.hooks, undefined);
});

test("REQ-IDE-005 AC3: Claude suppresses unrelated native Chat setup", () => {
  const settings = buildOpenVscodeSettings("/run/codeflare/openvscode/sidebar/claude/config");

  assert.equal(settings["chat.disableAIFeatures"], true);
});

test("REQ-IDE-005 AC2 + REQ-IDE-006 AC1: OpenVSCode launches official Claude with isolated unrestricted UI", () => {
  assert.deepEqual(buildOpenVscodeSettings("/run/codeflare/openvscode/sidebar/claude/config"), {
    "security.workspace.trust.enabled": false,
    "extensions.ignoreRecommendations": true,
    "extensions.allowed": { "*": true, "codeflare.codeflare-agent-sidebar": true },
    "workbench.startupEditor": "none",
    ...EXPECTED_TERMINAL_SETTINGS,
    "chat.titleBar.signIn.enabled": false,
    "chat.disableAIFeatures": true,
    "claudeCode.environmentVariables": [
      { name: "CLAUDE_CONFIG_DIR", value: "/run/codeflare/openvscode/sidebar/claude/config" },
    ],
    "claudeCode.useTerminal": false,
    "claudeCode.initialPermissionMode": "bypassPermissions",
    "claudeCode.disableLoginPrompt": true,
    "claudeCode.allowDangerouslySkipPermissions": true,
    "claudeCode.autosave": true,
    "claudeCode.preferredLocation": "sidebar",
    "claudeCode.hideOnboarding": true,
    "claudeCode.usePythonEnvironment": false,
  });
  assert.throws(() => buildOpenVscodeSettings("relative/config"), /absolute/i);
});

test("REQ-IDE-007 AC3: unrestricted mode keeps configuration isolation and telemetry controls", () => {
  const settings = buildManagedSettings();

  assert.deepEqual(settings.permissions, { defaultMode: "bypassPermissions" });
  assert.equal(settings.disableRemoteControl, true);
  assert.equal(settings.autoInstallIdeExtension, false);
  assert.deepEqual(settings.env, {
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL: "1",
    DISABLE_AUTOUPDATER: "1",
    DISABLE_TELEMETRY: "1",
  });
  assert.equal(settings.enableAllProjectMcpServers, false);
  assert.deepEqual(settings.enabledMcpjsonServers, []);
});

test("REQ-IDE-009 + REQ-IDE-021 + REQ-IDE-024: base settings suppress the legacy startup editor", () => {
  assert.deepEqual(buildBaseOpenVscodeSettings(), {
    "security.workspace.trust.enabled": false,
    "extensions.ignoreRecommendations": true,
    "extensions.allowed": { "*": true, "codeflare.codeflare-agent-sidebar": true },
    "workbench.startupEditor": "none",
    ...EXPECTED_TERMINAL_SETTINGS,
    "chat.titleBar.signIn.enabled": false,
  });
});

test("REQ-IDE-047: terminal workspaces default to Bash and keep the session agent selectable", () => {
  for (const settings of [
    buildBaseOpenVscodeSettings([], "terminal"),
    buildPiOpenVscodeSettings([], "terminal"),
    buildUnsupportedOpenVscodeSettings([], "terminal"),
    buildOpenVscodeSettings("/run/codeflare/openvscode/sidebar/claude/config", [], "terminal"),
  ]) {
    assert.equal(settings["terminal.integrated.defaultProfile.linux"], "Bash");
    assert.deepEqual(settings["terminal.integrated.profiles.linux"], EXPECTED_TERMINAL_PROFILES);
  }

  assert.equal(MANAGED_OPENVSCODE_SETTING_KEYS.includes("terminal.integrated.defaultProfile.linux"), true);
  assert.equal(MANAGED_OPENVSCODE_SETTING_KEYS.includes("terminal.integrated.profiles.linux"), true);
});

test("REQ-IDE-047: managed profiles suppress only the duplicate detected bash", () => {
  const profiles = buildBaseOpenVscodeSettings()["terminal.integrated.profiles.linux"];

  assert.equal(profiles.bash, null);
  assert.equal(Object.hasOwn(profiles, "tmux"), false);
});

test("REQ-IDE-047: VS Code workspaces default every inventory to the session agent profile", () => {
  for (const settings of [
    buildBaseOpenVscodeSettings([], "vscode"),
    buildPiOpenVscodeSettings([], "vscode"),
    buildUnsupportedOpenVscodeSettings([], "vscode"),
    buildOpenVscodeSettings("/run/codeflare/openvscode/sidebar/claude/config", [], "vscode"),
  ]) {
    assert.equal(settings["terminal.integrated.defaultProfile.linux"], "Codeflare Session Agent");
    assert.deepEqual(settings["terminal.integrated.profiles.linux"], EXPECTED_TERMINAL_PROFILES);
  }
});

test("REQ-IDE-047: invalid workspace values fail safely to the terminal default", () => {
  for (const workspace of [undefined, "", "unknown", "VSCODE", null]) {
    assert.equal(buildBaseOpenVscodeSettings([], workspace)["terminal.integrated.defaultProfile.linux"], "Bash");
  }
});

test("REQ-IDE-018 + REQ-IDE-019 AC6 + REQ-IDE-021 AC1 + REQ-IDE-033: Pi settings keep Inline edits in the invoking editor", () => {
  const settings = buildPiOpenVscodeSettings();
  assert.deepEqual(settings, {
    "security.workspace.trust.enabled": false,
    "extensions.ignoreRecommendations": true,
    "extensions.allowed": { "*": true, "codeflare.codeflare-agent-sidebar": true },
    "workbench.startupEditor": "none",
    ...EXPECTED_TERMINAL_SETTINGS,
    "chat.titleBar.signIn.enabled": false,
    "chat.disableAIFeatures": true,
    "accessibility.openChatEditedFiles": false,
    "chat.notifyWindowOnResponseReceived": "windowNotFocused",
    "chat.notifyWindowOnConfirmation": "windowNotFocused",
    "chat.agentFilesLocations": {
      "~/.claude/agents": false,
    },
  });
  assert.equal(settings["chat.agentFilesLocations"]["~/.copilot/agents"], undefined);
});

test("REQ-IDE-005: unsupported inventory suppresses native Chat and Copilot setup", () => {
  assert.deepEqual(buildUnsupportedOpenVscodeSettings(), {
    "security.workspace.trust.enabled": false,
    "extensions.ignoreRecommendations": true,
    "extensions.allowed": { "*": true, "codeflare.codeflare-agent-sidebar": true },
    "workbench.startupEditor": "none",
    ...EXPECTED_TERMINAL_SETTINGS,
    "chat.titleBar.signIn.enabled": false,
    "chat.disableAIFeatures": true,
  });
});

test("REQ-IDE-009: Claude settings also carry the base workspace-trust and recommendation keys", () => {
  const settings = buildOpenVscodeSettings("/run/codeflare/openvscode/sidebar/claude/config");

  assert.equal(settings["security.workspace.trust.enabled"], false);
  assert.equal(settings["extensions.ignoreRecommendations"], true);
  assert.deepEqual(settings["extensions.allowed"], { "*": true, "codeflare.codeflare-agent-sidebar": true });
  assert.equal(settings["workbench.startupEditor"], "none");
  assert.equal(settings["chat.titleBar.signIn.enabled"], false);
});

test("REQ-IDE-040 AC1: every inventory applies the managed user-extension allowance", () => {
  const expected = { "*": true, "codeflare.codeflare-agent-sidebar": true };
  assert.deepEqual(buildPiOpenVscodeSettings()["extensions.allowed"], expected);
  assert.deepEqual(buildUnsupportedOpenVscodeSettings()["extensions.allowed"], expected);
  assert.deepEqual(buildOpenVscodeSettings("/run/codeflare/openvscode/sidebar/claude/config")["extensions.allowed"], expected);
  assert.equal(MANAGED_OPENVSCODE_SETTING_KEYS.includes("extensions.allowed"), true);
});

test("REQ-IDE-042 AC2: company extension identities extend the personal allowance map", () => {
  const company = [
    { id: "cherrymarkdownpublisher.cherry-markdown" },
    { id: "acme.review-tools" },
  ];
  const expected = {
    "*": true,
    "codeflare.codeflare-agent-sidebar": true,
    "acme.review-tools": true,
    "cherrymarkdownpublisher.cherry-markdown": true,
  };

  assert.deepEqual(buildBaseOpenVscodeSettings(company)["extensions.allowed"], expected);
  assert.deepEqual(buildPiOpenVscodeSettings(company)["extensions.allowed"], expected);
  assert.deepEqual(buildUnsupportedOpenVscodeSettings(company)["extensions.allowed"], expected);
  assert.deepEqual(buildOpenVscodeSettings("/run/codeflare/openvscode/sidebar/claude/config", company)["extensions.allowed"], expected);
});
