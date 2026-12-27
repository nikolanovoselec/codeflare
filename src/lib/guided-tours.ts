// Shared wire constraints. Step names belong to the UI and can evolve independently.
export const tourIds = ['dashboard', 'vibe', 'code', 'tasks', 'storage', 'github', 'switcher', 'vscode', 'settings'] as const;
export const tourStepPattern = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
export const tourStepLimit = 48;
