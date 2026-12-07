'use strict';

const crypto = require('crypto');
const Pronto = require('./Pronto');
const Payload = require('./Payload');
const Manchester = require('./Manchester');

const DEFAULT_REPETITIONS = 5;

function createId() {
  return crypto.randomBytes(16).toString('hex');
}

function parseOptionalRepeat(value) {
  if (value === undefined || value === null || value === '') {
    return null;
  }
  const number = parseInt(value, 10);
  if (Number.isNaN(number)) {
    return null;
  }
  if (number < 1) {
    return 1;
  }
  if (number > 255) {
    return 255;
  }
  return number;
}

function clampRepeat(value) {
  const parsed = parseOptionalRepeat(value);
  return parsed === null ? DEFAULT_REPETITIONS : parsed;
}

function clampToggleCount(value) {
  const number = parseInt(value, 10);
  if (Number.isNaN(number)) {
    return 1;
  }
  if (number < 1) {
    return 1;
  }
  if (number > 255) {
    return 255;
  }
  return number;
}

function toggleValue(value) {
  return value === 0 || value === 1 ? value : null;
}

function inferLegacyDefaultRepetitions(buttons) {
  const values = [];
  const list = Array.isArray(buttons) ? buttons : [];
  for (let i = 0; i < list.length; i += 1) {
    const item = list[i];
    const signal = item && Array.isArray(item.signals) && item.signals[0]
      ? item.signals[0]
      : (item && item.signal ? item.signal : null);
    const parsed = signal ? parseOptionalRepeat(signal.repetitions) : null;
    if (parsed !== null) {
      values.push(parsed);
    }
  }
  if (!values.length) {
    return DEFAULT_REPETITIONS;
  }
  const first = values[0];
  if (values.every((value) => value === first)) {
    return first;
  }
  return DEFAULT_REPETITIONS;
}

function createToggleDescriptor(protocol, payload, partial) {
  const bits = Payload.normalize(payload);
  const detected = Manchester.toggleOf(protocol, bits);
  if (detected === null) {
    return null;
  }
  const source = partial && typeof partial === 'object' ? partial : {};
  const primary = toggleValue(source.primary) === null ? detected : toggleValue(source.primary);
  const observed = [];
  const values = Array.isArray(source.observed) ? source.observed : [detected];
  [primary].concat(values).forEach((value) => {
    const clean = toggleValue(value);
    if (clean !== null && observed.indexOf(clean) === -1) {
      observed.push(clean);
    }
  });
  return {
    type: 'bit',
    index: Manchester.toggleIndex(protocol, bits),
    canonical: 0,
    values: [0, 1],
    primary,
    observed,
    mode: source.mode === 'none' ? 'none' : 'bit',
    source: source.source ? String(source.source) : 'structure',
  };
}

function keepsToggleBit(descriptor) {
  return Boolean(descriptor && descriptor.mode === 'none');
}

function createSignalRecord(partial, options) {
  const source = partial || {};
  const recordOptions = options && typeof options === 'object' ? options : null;
  let parsed = null;
  if (source.pronto) {
    try {
      parsed = Pronto.fromPronto(source.pronto);
    } catch (error) {
      parsed = null;
    }
  }
  const protocol = source.protocol || (parsed && parsed.protocol) || null;
  const rawPayload = source.payload || (parsed && parsed.payload) || [];
  const toggleDescriptor = createToggleDescriptor(protocol, rawPayload, source.toggleDescriptor);
  const keepToggleBit = keepsToggleBit(toggleDescriptor);
  const payload = Manchester.isProtocol(protocol)
    ? (keepToggleBit ? Payload.normalize(rawPayload) : Manchester.normalize(protocol, rawPayload))
    : Payload.normalize(rawPayload);
  let pronto = source.pronto || (parsed && parsed.pronto) || '';
  let carrier = source.carrier || (parsed && parsed.carrier) || 38000;
  let timings = Array.isArray(source.timings)
    ? source.timings.slice()
    : (parsed && Array.isArray(parsed.timings) ? parsed.timings.slice() : []);
  if (toggleDescriptor && !keepToggleBit) {
    const canonical = Pronto.fromLearn(protocol, payload);
    pronto = canonical.pronto;
    carrier = canonical.carrier;
    timings = canonical.timings;
  }
  let repetitionsOverride = parseOptionalRepeat(source.repetitionsOverride);
  let repetitions;
  if (recordOptions && recordOptions.defaultRepetitions !== undefined) {
    const baseRepeat = clampRepeat(recordOptions.defaultRepetitions);
    if (repetitionsOverride === null && recordOptions.inferOverride) {
      const storedRepeat = parseOptionalRepeat(source.repetitions);
      if (storedRepeat !== null && storedRepeat !== baseRepeat) {
        repetitionsOverride = storedRepeat;
      }
    }
    repetitions = repetitionsOverride !== null ? repetitionsOverride : baseRepeat;
  } else {
    repetitions = repetitionsOverride !== null ? repetitionsOverride : clampRepeat(source.repetitions);
  }
  return {
    id: source.id || createId(),
    name: source.name || 'Signal',
    type: source.type || 'prontohex',
    pronto,
    protocol,
    payload,
    carrier,
    timings,
    toggleDescriptor,
    repetitions,
    repetitionsOverride,
    rxEnabled: source.rxEnabled !== false,
    rxSupported: Boolean(protocol && payload.length),
  };
}

function buildStore(buttons, remoteIcon, onCommandId, offCommandId, isRemote, defaultRepetitions) {
  const list = Array.isArray(buttons) ? buttons : [];
  const explicitDefault = parseOptionalRepeat(defaultRepetitions);
  const baseRepeat = explicitDefault !== null
    ? explicitDefault
    : inferLegacyDefaultRepetitions(list);
  const inferOverride = explicitDefault === null;
  const cleanButtons = list.map((item) => createButton(item, {
    defaultRepetitions: baseRepeat,
    inferOverride,
  }));
  return {
    version: 2,
    buttons: cleanButtons,
    remoteIcon: remoteIcon || null,
    onCommandId: onCommandId || null,
    offCommandId: offCommandId || null,
    isRemote: Boolean(isRemote || cleanButtons.length > 1 || onCommandId || offCommandId),
    defaultRepetitions: baseRepeat,
  };
}

function normalizeStore(store) {
  if (store && store.version === 2 && Array.isArray(store.buttons)) {
    const explicitDefault = parseOptionalRepeat(store.defaultRepetitions);
    const baseRepeat = explicitDefault !== null
      ? explicitDefault
      : inferLegacyDefaultRepetitions(store.buttons);
    const inferOverride = explicitDefault === null;
    const buttons = store.buttons.map((item) => createButton(item, {
      defaultRepetitions: baseRepeat,
      inferOverride,
    }));
    return {
      version: 2,
      buttons,
      remoteIcon: store.remoteIcon || null,
      onCommandId: store.onCommandId || null,
      offCommandId: store.offCommandId || null,
      isRemote: Boolean(store.isRemote || buttons.length > 1 || store.onCommandId || store.offCommandId),
      defaultRepetitions: baseRepeat,
    };
  }
  const legacy = [];
  if (store && Array.isArray(store.signals)) {
    legacy.push(...store.signals);
  } else if (store && store.signal) {
    legacy.push(store.signal);
  }
  const explicitDefault = store ? parseOptionalRepeat(store.defaultRepetitions) : null;
  const inferred = legacy.length && parseOptionalRepeat(legacy[0] && legacy[0].repetitions) !== null
    ? clampRepeat(legacy[0].repetitions)
    : DEFAULT_REPETITIONS;
  const baseRepeat = explicitDefault !== null ? explicitDefault : inferred;
  const buttons = [];
  if (legacy.length) {
    buttons.push({
      id: createId(),
      name: 'Signal',
      icon: null,
      signals: [createSignalRecord(legacy[0], {
        defaultRepetitions: baseRepeat,
        inferOverride: explicitDefault === null,
      })],
    });
  }
  return {
    version: 2,
    buttons,
    remoteIcon: store && store.remoteIcon ? store.remoteIcon : null,
    onCommandId: store && store.onCommandId || null,
    offCommandId: store && store.offCommandId || null,
    isRemote: Boolean(store && store.isRemote),
    defaultRepetitions: baseRepeat,
  };
}

function createButton(partial, options) {
  const source = Array.isArray(partial.signals) && partial.signals[0]
    ? partial.signals[0]
    : (partial.signal || null);
  return {
    id: partial.id || createId(),
    name: (partial.name && String(partial.name).trim()) || 'Signal',
    icon: partial.icon || null,
    signals: source ? [createSignalRecord(source, options)] : [],
  };
}

function getButtons(store) {
  return normalizeStore(store).buttons;
}

function getButton(store, buttonId) {
  const buttons = getButtons(store);
  if (!buttons.length) {
    return null;
  }
  if (buttonId) {
    const found = buttons.find((item) => item.id === buttonId);
    if (found) {
      return found;
    }
  }
  return buttons[0];
}

function getSignals(store) {
  const normalized = normalizeStore(store);
  const buttons = normalized.buttons;
  const result = [];
  for (let i = 0; i < buttons.length; i += 1) {
    if (buttons[i].signals[0]) {
      result.push(createSignalRecord(buttons[i].signals[0], {
        defaultRepetitions: normalized.defaultRepetitions,
        inferOverride: false,
      }));
    }
  }
  return result;
}

function getPrimary(store, buttonId) {
  const normalized = normalizeStore(store);
  const button = getButton(normalized, buttonId);
  return button && button.signals[0]
    ? createSignalRecord(button.signals[0], {
        defaultRepetitions: normalized.defaultRepetitions,
        inferOverride: false,
      })
    : null;
}

function getDefaultRepetitions(store) {
  return normalizeStore(store).defaultRepetitions;
}

function setDefaultRepetitions(store, defaultRepetitions) {
  const normalized = normalizeStore(store);
  const clean = clampRepeat(defaultRepetitions);
  const buttons = normalized.isRemote
    ? normalized.buttons
    : normalized.buttons.map((button) => {
        const signal = button.signals[0];
        if (!signal) {
          return button;
        }
        return Object.assign({}, button, {
          signals: [Object.assign({}, signal, {
            repetitionsOverride: null,
            repetitions: clean,
          })],
        });
      });
  return buildStore(
    buttons,
    normalized.remoteIcon,
    normalized.onCommandId,
    normalized.offCommandId,
    normalized.isRemote,
    clean
  );
}

function resolveButtonRepetitions(store, button, overrideRepeat) {
  const explicit = parseOptionalRepeat(overrideRepeat);
  if (explicit !== null) {
    return explicit;
  }
  const normalized = normalizeStore(store);
  const target = button && button.id
    ? getButton(normalized, button.id)
    : button;
  const record = target && Array.isArray(target.signals) && target.signals[0]
    ? target.signals[0]
    : null;
  const buttonOverride = record ? parseOptionalRepeat(record.repetitionsOverride) : null;
  if (buttonOverride !== null) {
    return buttonOverride;
  }
  return normalized.defaultRepetitions;
}

function isMulti(store) {
  return normalizeStore(store).isRemote;
}

function getDeviceIcon(store) {
  const normalized = normalizeStore(store);
  if (normalized.remoteIcon) {
    return normalized.remoteIcon;
  }
  if (normalized.buttons.length === 1 && normalized.buttons[0].icon) {
    return normalized.buttons[0].icon;
  }
  return null;
}

function withButton(store, button) {
  const normalized = normalizeStore(store);
  const buttons = normalized.buttons.slice();
  const clean = createButton(button, {
    defaultRepetitions: normalized.defaultRepetitions,
    inferOverride: false,
  });
  const index = buttons.findIndex((item) => item.id === clean.id);
  if (index >= 0) {
    buttons[index] = clean;
  } else {
    buttons.push(clean);
  }
  return buildStore(
    buttons,
    normalized.remoteIcon,
    normalized.onCommandId,
    normalized.offCommandId,
    normalized.isRemote,
    normalized.defaultRepetitions
  );
}

function removeButton(store, buttonId) {
  const normalized = normalizeStore(store);
  const buttons = normalized.buttons.filter((item) => item.id !== buttonId);
  return buildStore(
    buttons,
    normalized.remoteIcon,
    normalized.onCommandId,
    normalized.offCommandId,
    normalized.isRemote,
    normalized.defaultRepetitions
  );
}

function setRemoteIcon(store, icon) {
  const normalized = normalizeStore(store);
  return buildStore(
    normalized.buttons,
    icon,
    normalized.onCommandId,
    normalized.offCommandId,
    normalized.isRemote,
    normalized.defaultRepetitions
  );
}

function setOnOff(store, onCommandId, offCommandId) {
  const normalized = normalizeStore(store);
  return buildStore(
    normalized.buttons,
    normalized.remoteIcon,
    onCommandId,
    offCommandId,
    normalized.isRemote,
    normalized.defaultRepetitions
  );
}

function getOnOff(store) {
  const normalized = normalizeStore(store);
  return {
    onCommandId: normalized.onCommandId || null,
    offCommandId: normalized.offCommandId || null,
  };
}

function withPrimary(store, signal) {
  const normalized = normalizeStore(store);
  if (!normalized.buttons.length) {
    return withButton(store, { signals: [signal] });
  }
  const first = normalized.buttons[0];
  const replacement = first.signals[0]
    ? Object.assign({}, signal, { id: first.signals[0].id })
    : signal;
  return withButton(store, Object.assign({}, first, { signals: [replacement] }));
}

function matchResult(signal, protocol, payload) {
  const result = {
    matched: false,
    toggleVariant: false,
  };
  if (!signal || signal.rxEnabled === false || !signal.rxSupported) {
    return result;
  }
  if (!signal.protocol || signal.protocol !== protocol) {
    return result;
  }
  const storedPayload = Payload.normalize(signal.payload);
  const incomingPayload = Payload.normalize(payload);
  const stored = Manchester.matchBits(signal.protocol, storedPayload);
  const incoming = Manchester.matchBits(protocol, incomingPayload);
  if (!Payload.equal(stored, incoming)) {
    return result;
  }
  const descriptor = createToggleDescriptor(
    signal.protocol,
    storedPayload,
    signal.toggleDescriptor
  );
  const incomingToggle = Manchester.toggleOf(protocol, incomingPayload);
  result.matched = true;
  result.toggleVariant = Boolean(
    descriptor
    && descriptor.mode !== 'none'
    && incomingToggle !== null
    && descriptor.primary !== incomingToggle
  );
  return result;
}

function isToggleRecord(signal) {
  if (!signal) {
    return false;
  }
  const descriptor = createToggleDescriptor(signal.protocol, signal.payload, signal.toggleDescriptor);
  return Boolean(descriptor) && !keepsToggleBit(descriptor);
}

function matches(signal, protocol, payload) {
  return matchResult(signal, protocol, payload).matched;
}

function matchesWith(signal, protocol, payload, maxFlips) {
  if (!signal || signal.rxEnabled === false || !signal.rxSupported) {
    return false;
  }
  const allowed = Math.max(0, Math.floor(Number(maxFlips) || 0));
  if (allowed === 0) {
    return matchResult(signal, protocol, payload).matched;
  }
  const stored = Manchester.matchBits(signal.protocol, signal.payload);
  const incoming = Manchester.matchBits(protocol, payload);
  if (signal.protocol && protocol && signal.protocol !== protocol) {
    if (!(signal.protocol === 'generic' || protocol === 'generic')) {
      return false;
    }
  }
  return Payload.similarWithin(stored, incoming, allowed);
}

module.exports = {
  DEFAULT_REPETITIONS,
  createId,
  createSignalRecord,
  createButton,
  createToggleDescriptor,
  parseOptionalRepeat,
  clampRepeat,
  clampToggleCount,
  normalizeStore,
  buildStore,
  getButtons,
  getButton,
  getSignals,
  getPrimary,
  getDefaultRepetitions,
  setDefaultRepetitions,
  resolveButtonRepetitions,
  isMulti,
  getDeviceIcon,
  withButton,
  removeButton,
  setRemoteIcon,
  setOnOff,
  getOnOff,
  withPrimary,
  matchResult,
  isToggleRecord,
  matches,
  matchesWith,
};
