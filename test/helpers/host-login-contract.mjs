/**
 * A copy of the parts of Magpie's sign-in pipeline that a plugin's method has
 * to survive. Kept here so a change in the method shape fails a test instead of
 * failing inside a user's Magpie.
 */

export function magpiePassesInputs(method) {
  return (method.prompts?.length ?? 0) > 0;
}

export function emptyStaticSelects(methods) {
  return methods.filter((method) =>
    (method.prompts ?? []).some((prompt) => prompt.type === 'select' && !(prompt.options?.length > 0)),
  );
}

function promptApplies(prompt, answers) {
  if (typeof prompt.condition === 'function' && !prompt.condition(answers)) return false;
  const when = prompt.when;
  if (!when) return true;
  const value = answers?.[when.key];
  if (when.op === 'eq') return value === when.value;
  return true;
}

export function resolvePrompts(method, answers = {}) {
  const resolved = [];
  for (const prompt of method.prompts ?? []) {
    if (promptApplies(prompt, answers)) resolved.push(prompt);
  }
  return resolved;
}

/** Magpie copies only `select` answers into a sign-in's metadata. */
export function plainAnswers(method, answers = {}) {
  const kept = {};
  for (const prompt of method.prompts ?? []) {
    if (prompt.type === 'select' && answers[prompt.key] !== undefined) kept[prompt.key] = answers[prompt.key];
  }
  return kept;
}

export function passwordPrompts(method) {
  return (method.prompts ?? []).filter((prompt) => prompt.type === 'password');
}

/** What Magpie stores for a `{ type: 'success', key, metadata }` answer. */
export function storedSignIn(result) {
  if (!result || result.type !== 'success') return null;
  if (typeof result.key === 'string' && result.key !== '') {
    return { type: 'api', key: result.key, metadata: result.metadata };
  }
  if (typeof result.refresh === 'string' && result.refresh !== '') {
    return { type: 'oauth', refresh: result.refresh, access: result.access, expires: result.expires };
  }
  return null;
}
