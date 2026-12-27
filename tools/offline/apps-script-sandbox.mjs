import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const REPO_ROOT = path.resolve(__dirname, '..', '..');
export const CANDIDATE_APPS_SCRIPT_DIR = 'src/apps-script';
export const EXPECTED_CANDIDATE_PATHS = Object.freeze([
  `${CANDIDATE_APPS_SCRIPT_DIR}/Code.gs`,
  `${CANDIDATE_APPS_SCRIPT_DIR}/Sidebar.html`
]);

export const BLOCKED_CLOUD_GLOBALS = Object.freeze([
  'UrlFetchApp',
  'SpreadsheetApp',
  'DocumentApp',
  'Charts',
  'DriveApp',
  'MailApp',
  'GmailApp',
  'LockService',
  'CacheService',
  'HtmlService',
  'ScriptApp',
  'PropertiesService',
  'fetch',
  'XMLHttpRequest',
  'WebSocket'
]);

export function makeSandboxBlockedError(target, detail = '') {
  const suffix = detail ? ` (${detail})` : '';
  const error = new Error(
    `Offline sandbox blocked access to ${target}${suffix}. Live cloud/network globals are disabled.`
  );
  error.code = 'OFFLINE_SANDBOX_BLOCKED';
  error.blockedTarget = target;
  return error;
}

/**
 * Verifies that all Apps Script source files exist in src/apps-script/
 * and computes exact byte length and SHA-256 for each.
 */
export function verifyCandidateAppsScriptSources(repoRoot = REPO_ROOT) {
  const candidateDirAbs = path.join(repoRoot, CANDIDATE_APPS_SCRIPT_DIR);
  if (!fs.existsSync(candidateDirAbs) || !fs.statSync(candidateDirAbs).isDirectory()) {
    const err = new Error(
      `Missing Apps Script source directory on disk: ${CANDIDATE_APPS_SCRIPT_DIR}`
    );
    err.code = 'CANDIDATE_SOURCE_MISSING';
    throw err;
  }

  const verifiedFiles = [];
  for (const relPath of EXPECTED_CANDIDATE_PATHS) {
    const absPath = path.join(repoRoot, relPath);
    if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) {
      const err = new Error(
        `Missing Apps Script source file on disk: ${relPath}`
      );
      err.code = 'CANDIDATE_SOURCE_MISSING';
      throw err;
    }

    const buffer = fs.readFileSync(absPath);
    verifiedFiles.push({
      path: relPath,
      bytes: buffer.byteLength,
      sha256: crypto.createHash('sha256').update(buffer).digest('hex')
    });
  }

  return {
    directory: CANDIDATE_APPS_SCRIPT_DIR,
    verified: true,
    files: verifiedFiles
  };
}

function resolveAppsScriptSandboxSource(repoRoot, rawTarget, kind) {
  const target = rawTarget === undefined ? 'candidate' : rawTarget;
  if (target !== 'candidate' && target !== 'source') {
    const err = new Error(
      `Invalid Apps Script sandbox target: ${String(target)}. Expected "candidate" or "source".`
    );
    err.code = 'INVALID_SANDBOX_TARGET';
    throw err;
  }

  const candidateVerification = verifyCandidateAppsScriptSources(repoRoot);
  const relPath =
    kind === 'codeGs'
      ? `${CANDIDATE_APPS_SCRIPT_DIR}/Code.gs`
      : `${CANDIDATE_APPS_SCRIPT_DIR}/Sidebar.html`;
  const fileMeta = candidateVerification.files.find(entry => entry.path === relPath);
  const absPath = path.join(repoRoot, relPath);
  const sourceText = fs.readFileSync(absPath, 'utf8');
  return {
    snapshotVerification: null,
    candidateVerification,
    sourceText,
    sourceInfo: Object.freeze({
      target: 'candidate',
      path: relPath,
      bytes: fileMeta.bytes,
      sha256: fileMeta.sha256
    })
  };
}

function createBlockedGlobalProxy(name, recordBlocked) {
  const trigger = detail => {
    const err = makeSandboxBlockedError(name, detail);
    recordBlocked(err);
    throw err;
  };

  const fnTarget = function blockedSandboxGlobal() {
    trigger('call');
  };

  return new Proxy(fnTarget, {
    apply(_target, _thisArg, _args) {
      return trigger('call');
    },
    construct(_target, _args) {
      return trigger('new');
    },
    get(_target, prop) {
      if (typeof prop === 'symbol') {
        return undefined;
      }
      if (prop === 'name') {
        return name;
      }
      return trigger(`.${String(prop)}`);
    }
  });
}

function createGoogleScriptRunBarrier(rpcHandlers, recordBlocked) {
  const handlers = rpcHandlers && typeof rpcHandlers === 'object' ? rpcHandlers : null;

  function buildRunner(state) {
    return new Proxy(
      {},
      {
        get(_target, prop) {
          if (typeof prop === 'symbol') return undefined;
          if (prop === 'withSuccessHandler') {
            return callback => buildRunner({ ...state, onSuccess: callback });
          }
          if (prop === 'withFailureHandler') {
            return callback => buildRunner({ ...state, onFailure: callback });
          }
          if (prop === 'withUserObject') {
            return userObject => buildRunner({ ...state, userObject });
          }

          const methodName = String(prop);
          return (...args) => {
            if (!handlers || typeof handlers[methodName] !== 'function') {
              const err = makeSandboxBlockedError(`google.script.run.${methodName}`);
              recordBlocked(err);
              throw err;
            }

            try {
              const outcome = handlers[methodName](...args);
              if (outcome && typeof outcome === 'object' && outcome.__rpcThrow) {
                if (typeof state.onFailure === 'function') {
                  state.onFailure(outcome.__rpcThrow, state.userObject);
                  return undefined;
                }
                throw outcome.__rpcThrow;
              }
              if (typeof state.onSuccess === 'function') {
                state.onSuccess(outcome, state.userObject);
              }
              return outcome;
            } catch (err) {
              if (typeof state.onFailure === 'function') {
                state.onFailure(err, state.userObject);
                return undefined;
              }
              throw err;
            }
          };
        }
      }
    );
  }

  return buildRunner({ onSuccess: null, onFailure: null, userObject: undefined });
}

function createDeterministicDate(fixedNowIso = '2026-11-12T12:00:00Z') {
  const RealDate = Date;
  const parsed = RealDate.parse(fixedNowIso);
  if (!Number.isFinite(parsed)) {
    throw new Error(`Invalid fixedNowIso timestamp: ${fixedNowIso}`);
  }
  let currentMs = parsed;

  function SandboxDate(...args) {
    if (!new.target) {
      return new RealDate(currentMs).toString();
    }
    if (args.length === 0) {
      return Reflect.construct(RealDate, [currentMs], SandboxDate);
    }
    return Reflect.construct(RealDate, args, SandboxDate);
  }

  Object.setPrototypeOf(SandboxDate.prototype, RealDate.prototype);
  Object.setPrototypeOf(SandboxDate, RealDate);

  SandboxDate.now = () => currentMs;
  SandboxDate.UTC = (...args) => RealDate.UTC(...args);
  SandboxDate.parse = value => RealDate.parse(value);

  return {
    DateConstructor: SandboxDate,
    advanceMs(ms) {
      currentMs += Number(ms || 0);
    },
    setNowIso(nextIso) {
      const nextMs = RealDate.parse(nextIso);
      if (!Number.isFinite(nextMs)) {
        throw new Error(`Invalid nextIso timestamp: ${nextIso}`);
      }
      currentMs = nextMs;
    },
    getNowMs() {
      return currentMs;
    }
  };
}

function formatDateStandIn(date, timeZone = 'UTC', pattern = "yyyy-MM-dd'T'HH:mm:ss'Z'") {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    throw new Error('Utilities.formatDate requires a valid Date');
  }
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23'
  });
  const parts = Object.fromEntries(formatter.formatToParts(date).map(part => [part.type, part.value]));
  return String(pattern)
    .replaceAll("'T'", 'T')
    .replaceAll("'Z'", 'Z')
    .replaceAll('yyyy', parts.year)
    .replaceAll('MM', parts.month)
    .replaceAll('dd', parts.day)
    .replaceAll('HH', parts.hour)
    .replaceAll('mm', parts.minute)
    .replaceAll('ss', parts.second);
}

function createScriptPropertiesDouble(scriptProperties, recordBlocked) {
  const entries =
    scriptProperties instanceof Map
      ? Object.fromEntries(scriptProperties.entries())
      : { ...scriptProperties };

  const store = new Proxy(
    {
      getProperty(key) {
        const name = String(key || '');
        return Object.prototype.hasOwnProperty.call(entries, name) && entries[name] !== undefined && entries[name] !== null
          ? String(entries[name])
          : null;
      },
      getProperties() {
        return { ...entries };
      }
    },
    {
      get(target, prop) {
        if (typeof prop === 'symbol') return undefined;
        if (Object.prototype.hasOwnProperty.call(target, prop)) {
          return target[prop];
        }
        const err = makeSandboxBlockedError(`PropertiesService.ScriptProperties.${String(prop)}`);
        recordBlocked(err);
        throw err;
      }
    }
  );

  return new Proxy(
    {
      getScriptProperties() {
        return store;
      }
    },
    {
      get(target, prop) {
        if (typeof prop === 'symbol') return undefined;
        if (Object.prototype.hasOwnProperty.call(target, prop)) {
          return target[prop];
        }
        const err = makeSandboxBlockedError(`PropertiesService.${String(prop)}`);
        recordBlocked(err);
        throw err;
      }
    }
  );
}

function createUrlFetchDouble(urlFetchHandler, urlFetchCalls, recordBlocked) {
  return new Proxy(
    {
      fetch(url, params = {}) {
        let parsedPayload = undefined;
        if (params && typeof params.payload === 'string') {
          try {
            parsedPayload = JSON.parse(params.payload);
          } catch {
            parsedPayload = params.payload;
          }
        }
        const callRecord = {
          url: String(url),
          params: { ...params },
          parsedPayload
        };
        urlFetchCalls.push(callRecord);

        const rawReply = urlFetchHandler(String(url), params, callRecord);
        const hasExplicitBody =
          Boolean(rawReply) &&
          typeof rawReply === 'object' &&
          !Array.isArray(rawReply) &&
          Object.prototype.hasOwnProperty.call(rawReply, 'body') &&
          rawReply.body !== undefined;
        const hasExplicitStatus =
          Boolean(rawReply) &&
          typeof rawReply === 'object' &&
          !Array.isArray(rawReply) &&
          Number.isInteger(rawReply.statusCode);

        if (!hasExplicitStatus || !hasExplicitBody) {
          const err = new Error(
            `OFFLINE_MOCK_RESPONSE_REQUIRED: urlFetchHandler for ${String(url)} must return an explicit ` +
              '{ statusCode: <integer>, body: <string|object> } response; implicit 200/{} fallback is prohibited.'
          );
          err.code = 'OFFLINE_SANDBOX_BLOCKED';
          err.errorCode = 'OFFLINE_MOCK_RESPONSE_REQUIRED';
          err.blockedTarget = 'UrlFetchApp.fetch';
          recordBlocked(err);
          throw err;
        }

        const statusCode = rawReply.statusCode;
        const contentText =
          typeof rawReply.body === 'string'
            ? rawReply.body
            : JSON.stringify(rawReply.body);
        const headers = rawReply.headers ? { ...rawReply.headers } : {};

        return {
          getResponseCode() {
            return statusCode;
          },
          getContentText() {
            return contentText;
          },
          getHeaders() {
            return headers;
          }
        };
      }
    },
    {
      get(target, prop) {
        if (typeof prop === 'symbol') return undefined;
        if (Object.prototype.hasOwnProperty.call(target, prop)) {
          return target[prop];
        }
        const err = makeSandboxBlockedError(`UrlFetchApp.${String(prop)}`);
        recordBlocked(err);
        throw err;
      }
    }
  );
}

export const MOCK_DOCUMENT_ELEMENT_TYPES = Object.freeze({
  PARAGRAPH: 'PARAGRAPH',
  TABLE: 'TABLE',
  LIST_ITEM: 'LIST_ITEM',
  INLINE_IMAGE: 'INLINE_IMAGE'
});

function normalizeFromVmRealm(value, vmObjectProto, seen = new WeakMap()) {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (seen.has(value)) {
    return seen.get(value);
  }
  if (Array.isArray(value)) {
    const out = [];
    seen.set(value, out);
    for (const item of value) {
      out.push(normalizeFromVmRealm(item, vmObjectProto, seen));
    }
    return out;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto === vmObjectProto || proto === Object.prototype || proto === null) {
    const out = proto === null ? Object.create(null) : {};
    seen.set(value, out);
    for (const [key, val] of Object.entries(value)) {
      out[key] = normalizeFromVmRealm(val, vmObjectProto, seen);
    }
    return out;
  }
  return value;
}

/**
 * Helper to construct a minimal in-memory Document body tree compatible with
 * findSummaryChartInsertIndex_(body) without live DocumentApp access.
 */
export function createMockDocumentBody(elements = []) {
  const children = elements.map(spec => {
    const type = spec.type || MOCK_DOCUMENT_ELEMENT_TYPES.PARAGRAPH;
    const text = String(spec.text ?? '');
    return {
      type,
      text,
      getType() {
        return type;
      },
      asParagraph() {
        if (type !== MOCK_DOCUMENT_ELEMENT_TYPES.PARAGRAPH) {
          throw new Error(`Element of type ${type} is not a PARAGRAPH`);
        }
        return {
          getText() {
            return text;
          }
        };
      }
    };
  });

  return {
    getNumChildren() {
      return children.length;
    },
    getChild(index) {
      if (index < 0 || index >= children.length) {
        throw new RangeError(`Child index out of bounds: ${index}`);
      }
      return children[index];
    }
  };
}

function createDocumentAppDouble(documentAppOption, recordBlocked) {
  const hasDocumentsMap =
    documentAppOption &&
    typeof documentAppOption === 'object' &&
    documentAppOption.documentsById &&
    typeof documentAppOption.documentsById === 'object';

  return new Proxy(
    {
      ElementType: MOCK_DOCUMENT_ELEMENT_TYPES,
      ...(hasDocumentsMap
        ? {
            openById(docId) {
              const doc = documentAppOption.documentsById[docId];
              if (!doc) {
                const err = makeSandboxBlockedError('DocumentApp.openById', `unregistered mock docId=${docId}`);
                recordBlocked(err);
                throw err;
              }
              return doc;
            }
          }
        : {})
    },
    {
      get(target, prop) {
        if (typeof prop === 'symbol') return undefined;
        if (Object.prototype.hasOwnProperty.call(target, prop)) {
          return target[prop];
        }
        const err = makeSandboxBlockedError(`DocumentApp.${String(prop)}`);
        recordBlocked(err);
        throw err;
      }
    }
  );
}

function createHistorySpreadsheetAppDouble(historySheetRows, historySheetName, recordBlocked) {
  if (historySheetRows !== null && !Array.isArray(historySheetRows)) {
    throw new TypeError('options.historySheetRows must be null or an array of row arrays');
  }

  const expectedSheetName = historySheetName || 'История отчётов';
  const normalizedRows =
    historySheetRows === null
      ? null
      : historySheetRows.map(row =>
          Array.isArray(row) ? row.map(cell => (cell === undefined || cell === null ? '' : String(cell))) : []
        );

  const dataRangeStandIn =
    normalizedRows === null
      ? null
      : new Proxy(
          {
            getDisplayValues() {
              return normalizedRows.map(row => [...row]);
            }
          },
          {
            get(target, prop) {
              if (typeof prop === 'symbol') return undefined;
              if (Object.prototype.hasOwnProperty.call(target, prop)) {
                return target[prop];
              }
              const err = makeSandboxBlockedError(`SpreadsheetApp.Sheet.DataRange.${String(prop)}`);
              recordBlocked(err);
              throw err;
            }
          }
        );

  const sheetStandIn =
    normalizedRows === null
      ? null
      : new Proxy(
          {
            getLastRow() {
              return normalizedRows.length;
            },
            getDataRange() {
              return dataRangeStandIn;
            }
          },
          {
            get(target, prop) {
              if (typeof prop === 'symbol') return undefined;
              if (Object.prototype.hasOwnProperty.call(target, prop)) {
                return target[prop];
              }
              const err = makeSandboxBlockedError(`SpreadsheetApp.Sheet.${String(prop)}`);
              recordBlocked(err);
              throw err;
            }
          }
        );

  const activeSpreadsheetStandIn = new Proxy(
    {
      getSheetByName(name) {
        if (String(name || '') !== expectedSheetName || sheetStandIn === null) {
          return null;
        }
        return sheetStandIn;
      }
    },
    {
      get(target, prop) {
        if (typeof prop === 'symbol') return undefined;
        if (Object.prototype.hasOwnProperty.call(target, prop)) {
          return target[prop];
        }
        const err = makeSandboxBlockedError(`SpreadsheetApp.ActiveSpreadsheet.${String(prop)}`);
        recordBlocked(err);
        throw err;
      }
    }
  );

  return new Proxy(
    {
      getActiveSpreadsheet() {
        return activeSpreadsheetStandIn;
      }
    },
    {
      get(target, prop) {
        if (typeof prop === 'symbol') return undefined;
        if (Object.prototype.hasOwnProperty.call(target, prop)) {
          return target[prop];
        }
        const err = makeSandboxBlockedError(`SpreadsheetApp.${String(prop)}`);
        recordBlocked(err);
        throw err;
      }
    }
  );
}

/**
 * Loads and evaluates src/apps-script/Code.gs inside an isolated node:vm
 * context with fail-closed cloud/network globals.
 *
 * Timezone boundary note: `options.timeZone` configures `Session.getScriptTimeZone()`
 * and `Utilities.formatDate` only; JavaScript `Date` local getters (`getFullYear`,
 * `getMonth`, `getDate`) follow the host Node process `TZ`, not full V8 timezone emulation.
 */
export function createCodeGsSandbox(options = {}) {
  const repoRoot = options.repoRoot || REPO_ROOT;
  const {
    snapshotVerification,
    candidateVerification,
    sourceText: codeGsSource,
    sourceInfo
  } = resolveAppsScriptSandboxSource(repoRoot, options.target, 'codeGs');

  const blockedAttempts = [];
  const recordBlocked = err => blockedAttempts.push({ target: err.blockedTarget, message: err.message });
  const urlFetchCalls = [];
  const sleeps = [];
  const consoleErrors = [];

  const clock = createDeterministicDate(options.fixedNowIso || '2026-11-12T12:00:00Z');
  let uuidCounter = 0;

  const utilitiesStandIn = new Proxy(
    {
      getUuid() {
        uuidCounter += 1;
        return `00000000-0000-4000-8000-${String(uuidCounter).padStart(12, '0')}`;
      },
      sleep(ms) {
        const duration = Number(ms || 0);
        sleeps.push(duration);
        if (options.advanceClockOnSleep !== false) {
          clock.advanceMs(duration);
        }
      },
      formatDate(date, timeZone, format) {
        return formatDateStandIn(date, timeZone || options.timeZone || 'Europe/Moscow', format);
      }
    },
    {
      get(target, prop) {
        if (typeof prop === 'symbol') return undefined;
        if (Object.prototype.hasOwnProperty.call(target, prop)) {
          return target[prop];
        }
        const err = makeSandboxBlockedError(`Utilities.${String(prop)}`);
        recordBlocked(err);
        throw err;
      }
    }
  );

  const sessionStandIn = new Proxy(
    {
      getScriptTimeZone() {
        return options.timeZone || 'Europe/Moscow';
      }
    },
    {
      get(target, prop) {
        if (typeof prop === 'symbol') return undefined;
        if (Object.prototype.hasOwnProperty.call(target, prop)) {
          return target[prop];
        }
        const err = makeSandboxBlockedError(`Session.${String(prop)}`);
        recordBlocked(err);
        throw err;
      }
    }
  );

  const contextObject = {
    Date: clock.DateConstructor,
    Utilities: utilitiesStandIn,
    Session: sessionStandIn,
    URL,
    URLSearchParams,
    console: {
      log() {},
      info() {},
      warn() {},
      error(...args) {
        consoleErrors.push(args.map(item => String(item)).join(' '));
      }
    },
    google: {
      script: {
        run: createGoogleScriptRunBarrier(null, recordBlocked)
      }
    }
  };

  for (const name of BLOCKED_CLOUD_GLOBALS) {
    contextObject[name] = createBlockedGlobalProxy(name, recordBlocked);
  }

  if (options.scriptProperties) {
    contextObject.PropertiesService = createScriptPropertiesDouble(options.scriptProperties, recordBlocked);
  }

  if (typeof options.urlFetchHandler === 'function') {
    contextObject.UrlFetchApp = createUrlFetchDouble(options.urlFetchHandler, urlFetchCalls, recordBlocked);
  }

  if (options.documentApp) {
    contextObject.DocumentApp = createDocumentAppDouble(options.documentApp, recordBlocked);
  }

  if (Object.prototype.hasOwnProperty.call(options, 'historySheetRows') && options.historySheetRows !== undefined) {
    contextObject.SpreadsheetApp = createHistorySpreadsheetAppDouble(
      options.historySheetRows,
      options.historySheetName,
      recordBlocked
    );
  }

  contextObject.globalThis = contextObject;
  const vmContext = vm.createContext(contextObject);
  const vmObjectProto = vm.runInContext('Object.prototype', vmContext);

  const script = new vm.Script(codeGsSource, {
    filename: sourceInfo.path
  });
  script.runInContext(vmContext);

  return {
    snapshotVerification,
    candidateVerification,
    sourceInfo,
    context: vmContext,
    blockedAttempts,
    urlFetchCalls,
    sleeps,
    consoleErrors,
    clock,
    getSettings() {
      return normalizeFromVmRealm(vm.runInContext('SETTINGS', vmContext), vmObjectProto);
    },
    call(fnName, ...args) {
      const fn = vmContext[fnName];
      if (typeof fn !== 'function') {
        throw new Error(`Function ${fnName} is not defined in ${sourceInfo.path}`);
      }
      return normalizeFromVmRealm(fn(...args), vmObjectProto);
    }
  };
}

function unescapeHtmlEntities(text) {
  return String(text || '')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&');
}

function parseAttributes(attrSource) {
  const attrs = {};
  const attrRegex = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match;
  while ((match = attrRegex.exec(attrSource)) !== null) {
    const key = match[1].toLowerCase();
    const rawVal = match[2] ?? match[3] ?? match[4];
    attrs[key] = rawVal === undefined ? '' : unescapeHtmlEntities(rawVal);
  }
  return attrs;
}

class MockClassList {
  constructor(initialClassName = '', onSync = () => {}) {
    this._set = new Set(
      String(initialClassName || '')
        .split(/\s+/)
        .filter(Boolean)
    );
    this._onSync = onSync;
  }

  _syncFromString(className) {
    this._set = new Set(
      String(className || '')
        .split(/\s+/)
        .filter(Boolean)
    );
  }

  _emit() {
    this._onSync([...this._set].join(' '));
  }

  add(...tokens) {
    for (const token of tokens) {
      if (token) this._set.add(String(token));
    }
    this._emit();
  }

  remove(...tokens) {
    for (const token of tokens) {
      this._set.delete(String(token));
    }
    this._emit();
  }

  toggle(token, force) {
    const key = String(token);
    if (force === true) {
      this._set.add(key);
      this._emit();
      return true;
    }
    if (force === false) {
      this._set.delete(key);
      this._emit();
      return false;
    }
    if (this._set.has(key)) {
      this._set.delete(key);
      this._emit();
      return false;
    }
    this._set.add(key);
    this._emit();
    return true;
  }

  contains(token) {
    return this._set.has(String(token));
  }

  toString() {
    return [...this._set].join(' ');
  }
}

class MockDomElement {
  constructor(tagName, attrs = {}, ownerDocument = null) {
    this.tagName = String(tagName || 'div').toUpperCase();
    this.id = attrs.id || '';
    this.type = attrs.type || '';
    this._value = attrs.value !== undefined ? String(attrs.value) : '';
    this.checked = Object.prototype.hasOwnProperty.call(attrs, 'checked');
    this.disabled = Object.prototype.hasOwnProperty.call(attrs, 'disabled');
    this.hidden = Object.prototype.hasOwnProperty.call(attrs, 'hidden');
    this._textContent = '';
    this._innerHTML = '';
    this.dataset = {};
    this.style = {};
    this.children = [];
    this.onclick = null;
    this.onchange = null;
    this.oninput = null;
    this.href = attrs.href || '';
    this.target = attrs.target || '';
    this.rel = attrs.rel || '';
    this._ownerDocument = ownerDocument;

    this._className = attrs.class || '';
    this.classList = new MockClassList(this._className, synced => {
      this._className = synced;
    });
  }

  get className() {
    return this._className;
  }

  set className(next) {
    this._className = String(next || '');
    this.classList._syncFromString(this._className);
  }

  get value() {
    return this._value;
  }

  set value(next) {
    this._value = next === undefined || next === null ? '' : String(next);
  }

  get options() {
    if (this.tagName !== 'SELECT') {
      return [];
    }
    return this.children.filter(child => child && child.tagName === 'OPTION');
  }

  get textContent() {
    if (this.children.length > 0 && !this._textContent) {
      return this.children.map(child => child.textContent).join('');
    }
    return this._textContent;
  }

  set textContent(next) {
    const str = next === undefined || next === null ? '' : String(next);
    this._textContent = str;
    this._innerHTML = str;
    this.children = [];
  }

  get innerHTML() {
    return this._innerHTML;
  }

  set innerHTML(html) {
    const str = html === undefined || html === null ? '' : String(html);
    this._innerHTML = str;
    this._textContent = unescapeHtmlEntities(str.replace(/<[^>]*>/g, ''));
    this.children = [];

    if (this.tagName === 'SELECT' && str) {
      const optionRegex = /<option\b([^>]*)>([\s\S]*?)<\/option>/gi;
      let match;
      while ((match = optionRegex.exec(str)) !== null) {
        const optAttrs = parseAttributes(match[1]);
        const opt = new MockDomElement('option', optAttrs, this._ownerDocument);
        const text = unescapeHtmlEntities(match[2].replace(/<[^>]*>/g, '').trim());
        opt._textContent = text;
        opt._innerHTML = match[2];
        if (!Object.prototype.hasOwnProperty.call(optAttrs, 'value')) {
          opt.value = text;
        }
        this.children.push(opt);
      }
      if (this.children.length > 0 && !this.children.some(opt => opt.value === this._value)) {
        const explicitSelected = this.children.find(opt => opt._selectedAttr);
        this._value = explicitSelected ? explicitSelected.value : this.children[0].value;
      }
    }
  }

  appendChild(child) {
    this.children.push(child);
    if (this.tagName === 'SELECT' && child && child.tagName === 'OPTION' && this.children.length === 1 && !this._value) {
      this._value = child.value;
    }
    return child;
  }

  focus() {
    if (this._ownerDocument) {
      this._ownerDocument.activeElement = this;
    }
  }
}

export function parseSidebarHtmlSnapshot(htmlSource) {
  const scriptBlocks = [];
  const scriptRegex = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
  let scriptMatch;
  while ((scriptMatch = scriptRegex.exec(htmlSource)) !== null) {
    const prefix = htmlSource.slice(0, scriptMatch.index);
    const startLine = prefix.split('\n').length;
    scriptBlocks.push({
      code: scriptMatch[1],
      startLine
    });
  }

  if (scriptBlocks.length === 0) {
    throw new Error('No inline <script> blocks found in Sidebar.html');
  }

  const htmlWithoutScriptsOrStyles = htmlSource
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '');

  const selectBlocks = new Map();
  const selectRegex = /<select\b([^>]*)>([\s\S]*?)<\/select>/gi;
  let selectMatch;
  while ((selectMatch = selectRegex.exec(htmlWithoutScriptsOrStyles)) !== null) {
    const attrs = parseAttributes(selectMatch[1]);
    if (attrs.id) {
      selectBlocks.set(attrs.id, { attrs, innerHtml: selectMatch[2] });
    }
  }

  const elementSpecs = [];
  const seenIds = new Set();
  const tagRegex = /<([a-zA-Z][a-zA-Z0-9]*)\b([^>]*)>/g;
  let tagMatch;
  while ((tagMatch = tagRegex.exec(htmlWithoutScriptsOrStyles)) !== null) {
    const tagName = tagMatch[1].toLowerCase();
    const attrs = parseAttributes(tagMatch[2]);
    if (!attrs.id || seenIds.has(attrs.id)) {
      continue;
    }
    seenIds.add(attrs.id);
    const selectInfo = selectBlocks.get(attrs.id);
    elementSpecs.push({
      tagName,
      attrs,
      selectInnerHtml: selectInfo ? selectInfo.innerHtml : null
    });
  }

  return {
    scriptBlocks,
    elementSpecs
  };
}

/**
 * Loads and evaluates the inline <script>...</script> blocks from
 * src/apps-script/Sidebar.html inside an isolated node:vm context with
 * a deterministic DOM element map seeded from HTML id="..." elements
 * and fail-closed network/cloud globals.
 */
export function createSidebarSandbox(options = {}) {
  const repoRoot = options.repoRoot || REPO_ROOT;
  const {
    snapshotVerification,
    candidateVerification,
    sourceText: sidebarHtml,
    sourceInfo
  } = resolveAppsScriptSandboxSource(repoRoot, options.target, 'sidebar');
  const { scriptBlocks, elementSpecs } = parseSidebarHtmlSnapshot(sidebarHtml);

  const blockedAttempts = [];
  const recordBlocked = err => blockedAttempts.push({ target: err.blockedTarget, message: err.message });

  const clock = createDeterministicDate(options.fixedNowIso || '2026-11-12T12:00:00Z');

  const elementsById = new Map();
  const docListeners = new Map();
  const winListeners = new Map();

  const mockDocument = {
    readyState: options.autoInit === true ? 'complete' : 'loading',
    activeElement: null,
    getElementById(id) {
      return elementsById.get(String(id)) || null;
    },
    createElement(tagName) {
      return new MockDomElement(tagName, {}, mockDocument);
    },
    addEventListener(type, listener) {
      const list = docListeners.get(type) || [];
      list.push(listener);
      docListeners.set(type, list);
    }
  };

  for (const spec of elementSpecs) {
    const el = new MockDomElement(spec.tagName, spec.attrs, mockDocument);
    if (spec.selectInnerHtml !== null) {
      el.innerHTML = spec.selectInnerHtml;
    }
    elementsById.set(el.id, el);
  }

  const googleGlobal =
    options.omitGoogleGlobal === true
      ? undefined
      : {
          script: {
            run: createGoogleScriptRunBarrier(options.rpcHandlers || null, recordBlocked)
          }
        };

  const contextObject = {
    Date: clock.DateConstructor,
    document: mockDocument,
    URL,
    URLSearchParams,
    console: {
      log() {},
      info() {},
      warn() {},
      error() {}
    },
    addEventListener(type, listener) {
      const list = winListeners.get(type) || [];
      list.push(listener);
      winListeners.set(type, list);
    }
  };

  if (googleGlobal !== undefined) {
    contextObject.google = googleGlobal;
  }

  for (const name of BLOCKED_CLOUD_GLOBALS) {
    contextObject[name] = createBlockedGlobalProxy(name, recordBlocked);
  }

  contextObject.window = contextObject;
  contextObject.globalThis = contextObject;

  const vmContext = vm.createContext(contextObject);
  const vmObjectProto = vm.runInContext('Object.prototype', vmContext);

  for (const block of scriptBlocks) {
    const script = new vm.Script(block.code, {
      filename: sourceInfo.path,
      lineOffset: block.startLine - 1
    });
    script.runInContext(vmContext);
  }

  return {
    snapshotVerification,
    candidateVerification,
    sourceInfo,
    context: vmContext,
    window: vmContext,
    document: mockDocument,
    elementsById,
    blockedAttempts,
    clock,
    getElement(id) {
      const el = elementsById.get(String(id));
      if (!el) {
        throw new Error(`Element #${id} does not exist in ${sourceInfo.path}`);
      }
      return el;
    },
    call(fnName, ...args) {
      const fn = vmContext[fnName];
      if (typeof fn !== 'function') {
        throw new Error(`Function ${fnName} is not defined in ${sourceInfo.path}`);
      }
      return normalizeFromVmRealm(fn(...args), vmObjectProto);
    },
    dispatchDOMContentLoaded() {
      mockDocument.readyState = 'complete';
      const listeners = docListeners.get('DOMContentLoaded') || [];
      docListeners.delete('DOMContentLoaded');
      for (const listener of listeners) {
        listener();
      }
    },
    getState() {
      return normalizeFromVmRealm(
        vm.runInContext(
          `({
          panelInitialized,
          reportInFlight,
          profileCreateMode,
          profilesLoaded,
          projectCatalogLoaded,
          gscCatalogLoaded,
          selectedPositionFrom,
          selectedPositionTo,
          positionPreflightState,
          positionPreflightResult,
          positionPreflightError,
          positionDateOverrides,
          selectedGscFrom,
          selectedGscTo,
          selectedGscComparisonMonth,
          gscRangeAwaitingEnd
        })`,
          vmContext
        ),
        vmObjectProto
      );
    }
  };
}
