const aiSampleWarning = 'Для ИИ-анализа использована сокращённая выборка. Расчётные данные отчёта сохранены полностью.';
const aiInvalidResponse = 'OpenAI вернул ответ в неожиданном формате.';

function aiLimitations(base, limitations) {
  if (!base.ai_input_sampled) return limitations;
  return [aiSampleWarning, ...limitations.filter(item => item !== aiSampleWarning)].slice(0, 4);
}

function aiWrappedQuotaError(message) {
  const wrapped = /^429\s+-\s+(\{[\s\S]*\})$/.exec(message);
  if (!wrapped) return false;
  try {
    return JSON.parse(wrapped[1])?.error?.code === 'insufficient_quota';
  } catch {
    return false;
  }
}

function aiResponseFailure(raw) {
  if (raw.status === 'incomplete') {
    return raw.incomplete_details?.reason === 'max_output_tokens'
      ? 'OpenAI исчерпал лимит объёма ответа ИИ.'
      : 'OpenAI вернул неполный ответ ИИ.';
  }

  const error = raw.error;
  // HTTP Request may preserve the structured error, wrap it in a response,
  // or expose only an n8n message. Only fixed diagnostics leave this node.
  const providerError = error?.response?.data?.error ?? error?.response?.body?.error ??
    error?.error ?? raw.body?.error;
  const codes = [providerError?.code, providerError?.type, error?.code, error?.type,
    error?.cause?.code, raw.code];
  const statuses = [error?.response?.status, error?.response?.statusCode, error?.status,
    error?.statusCode, error?.httpCode, error?.details?.httpCode, raw.statusCode, raw.status, raw.httpCode]
    .filter(value => typeof value === 'string' || typeof value === 'number').map(String);
  const messages = [error, error?.message, error?.description, raw.message]
    .filter(value => typeof value === 'string').map(value => value.slice(0, 1_024).trim());

  if (codes.includes('insufficient_quota') || messages.some(aiWrappedQuotaError)) return 'Исчерпана квота OpenAI.';
  if (codes.includes('rate_limit_exceeded') || statuses.includes('429') ||
      messages.some(message => /^429(?:\s|:|-|$)|^The service is receiving too many requests from you\b/i.test(message))) {
    return 'OpenAI ограничил частоту запросов (HTTP 429).';
  }
  if (codes.includes('invalid_api_key') || statuses.includes('401') ||
      messages.some(message => /^401(?:\s|:|-|$)|^Authorization failed - please check your credentials\b/i.test(message))) {
    return 'OpenAI отклонил авторизацию (HTTP 401).';
  }
  if (codes.some(code => ['ETIMEDOUT', 'ESOCKETTIMEDOUT', 'ECONNABORTED', 'UND_ERR_CONNECT_TIMEOUT'].includes(code)) ||
      messages.some(message => /^(?:(?:The )?request timed out|The connection timed out|connect ETIMEDOUT|timeout of \d+ms exceeded)\b/i.test(message))) {
    return 'Истекло время ожидания ответа OpenAI.';
  }

  if (error || providerError || (raw.status !== undefined && raw.status !== 'completed') ||
      statuses.some(status => /^[45]\d\d$/.test(status))) {
    return 'OpenAI не завершил ИИ-анализ из-за ошибки запроса.';
  }
  return null;
}
