function aiUtf8Bytes(text) {
  let bytes = 0;
  for (const character of text) {
    const point = character.codePointAt(0);
    bytes += point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4;
  }
  return bytes;
}

function aiOmitField(key, omitLinks) {
  return omitLinks && (key === 'link_spans' || key === 'task_link_spans');
}

function aiJsonWithinBudget(value, budget, omitLinks) {
  // Stop serialization early on oversized inputs. Exact JSON UTF-8 length is
  // checked after this cheap lower bound based on visited keys and values.
  const overBudget = {};
  let minimum = 0;
  try {
    const json = JSON.stringify(value, function (key, part) {
      if (aiOmitField(key, omitLinks)) return undefined;
      if (part !== undefined) {
        minimum += (Array.isArray(this) ? 0 : key.length) + (typeof part === 'string' ? part.length : 1);
        if (minimum > budget) throw overBudget;
      }
      return part;
    });
    return json !== undefined && aiUtf8Bytes(json) <= budget ? json : null;
  } catch (error) {
    // Very deep JSON inputs can exceed the serializer's recursion limit.
    if (error !== overBudget && !(error instanceof RangeError)) throw error;
    return null;
  }
}

function aiSampleString(value, budget) {
  const suffix = '…';
  let min = 0;
  let max = Math.min(value.length, budget, 600);
  while (min < max) {
    const middle = Math.ceil((min + max) / 2);
    const prefix = value.slice(0, middle).replace(/[\uD800-\uDBFF]$/, '');
    if (aiUtf8Bytes(JSON.stringify(prefix + suffix)) <= budget) min = middle;
    else max = middle - 1;
  }
  if (budget < 5) return '""';
  return JSON.stringify(value.slice(0, min).replace(/[\uD800-\uDBFF]$/, '') + suffix);
}

function aiSampleValue(value, budget, omitLinks, depth, field = '') {
  if (value === undefined || budget < 4) return null;
  const whole = aiJsonWithinBudget(value, budget, omitLinks);
  if (whole !== null) return whole;
  if (typeof value === 'string') return aiSampleString(value, budget);
  if (value === null || typeof value !== 'object') return null;

  let remaining = budget - 2; // JSON braces or brackets
  const parts = [];
  if (Array.isArray(value)) {
    if (depth >= 9) return '[]';
    // Repeated tracker rows receive less room than the classified sections.
    const limit = field === 'current_tasks' || field === 'next_tasks' ? 3 : 12;
    const count = Math.min(value.length, limit, Math.max(1, Math.floor(remaining / 400)));
    for (let index = 0; index < count; index += 1) {
      const fragment = aiSampleValue(value[index], Math.floor(remaining / (count - index)) - 1,
        omitLinks, depth + 1);
      if (fragment !== null) {
        parts.push(fragment);
        remaining -= aiUtf8Bytes(fragment) + 1;
      }
    }
    return '[' + parts.join(',') + ']';
  }

  if (depth >= 9) return '{}';
  const pending = [];
  // Retain small metrics, status values and date ranges before sharing the
  // rest of the budget among longer text fields and lists of examples.
  for (const key of Object.keys(value).slice(0, 96)) {
    if (key.length > 96 || aiOmitField(key, omitLinks) || value[key] === undefined) continue;
    const label = JSON.stringify(key) + ':';
    const overhead = aiUtf8Bytes(label) + 1;
    if (remaining <= overhead) continue;
    const fragment = aiJsonWithinBudget(value[key], Math.min(768, remaining - overhead), omitLinks);
    if (fragment === null) {
      pending.push({ key, label, overhead });
      continue;
    }
    parts.push(label + fragment);
    remaining -= overhead + aiUtf8Bytes(fragment);
  }
  for (const [index, { key, label, overhead }] of pending.entries()) {
    const allowance = Math.floor(remaining / (pending.length - index)) - overhead;
    const fragment = aiSampleValue(value[key], allowance, omitLinks, depth + 1, key);
    if (fragment === null) continue;
    parts.push(label + fragment);
    remaining -= overhead + aiUtf8Bytes(fragment);
  }
  return '{' + parts.join(',') + '}';
}

function boundedAiContext(context, budget, omitLinks = false) {
  const original = aiJsonWithinBudget(context, budget, omitLinks);
  if (original !== null) return { json: original, sampled: false };
  const marker = '"ai_input_sampled":true';
  const projected = aiSampleValue(context, budget - aiUtf8Bytes(marker) - 1, omitLinks, 0);
  const fields = projected?.startsWith('{') ? projected.slice(1, -1) : '';
  return { json: '{' + marker + (fields ? ',' + fields : '') + '}', sampled: true };
}
