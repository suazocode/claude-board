// Model aliases the `claude` CLI accepts for --model. On an agent, '' means "inherit from the agent it reports to";
// an agent with no reporting line and no model falls back to DEFAULT_MODEL.
export const MODELS = ['opus', 'sonnet', 'haiku'];
export const DEFAULT_MODEL = 'sonnet';
// Models an agent may use only after Chris approves a request (see src/runner/fable.js). Never in MODELS, never in a dropdown,
// a PATCH body, a team file or an override: checkModel refuses them unless the runner passes allowGated for one approved launch.
export const GATED_MODELS = ['fable'];
export const MODEL_LABEL = { opus: 'Opus (most capable)', sonnet: 'Sonnet (balanced)', haiku: 'Haiku (fast, cheap)' };
