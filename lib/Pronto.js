'use strict';

const Payload = require('./Payload');
const Manchester = require('./Manchester');

const PROTOCOL_PRIORITY = [
  'rc6_mode6a',
  'rc6_mode0',
  'rc5',
  'nec',
  'sony',
  'samsung',
  'jvc',
  'panasonic',
  'generic',
];

const PROTOCOL_META = {
  nec: {
    label: 'NEC',
    carrier: 38000,
    sof: [9000, 4500],
    words: [
      [560, 560],
      [560, 1690],
    ],
    eof: [560],
    minLength: 32,
    maxLength: 32,
  },
  sony: {
    label: 'Sony SIRC',
    carrier: 40000,
    sof: [2400, 600],
    words: [
      [600, 600],
      [1200, 600],
    ],
    eof: [600],
    minLength: 12,
    maxLength: 20,
  },
  samsung: {
    label: 'Samsung',
    carrier: 38000,
    sof: [4500, 4500],
    words: [
      [560, 560],
      [560, 1690],
    ],
    eof: [560],
    minLength: 32,
    maxLength: 48,
  },
  jvc: {
    label: 'JVC',
    carrier: 38000,
    sof: [8400, 4200],
    words: [
      [525, 525],
      [525, 1575],
    ],
    eof: [525],
    minLength: 16,
    maxLength: 16,
  },
  panasonic: {
    label: 'Panasonic',
    carrier: 37000,
    sof: [3500, 1750],
    words: [
      [435, 435],
      [435, 1300],
    ],
    eof: [435],
    minLength: 48,
    maxLength: 48,
  },
  rc5: {
    label: 'RC5',
    carrier: 36000,
    biphase: true,
    minLength: 14,
    maxLength: 14,
  },
  rc6_mode0: {
    label: 'RC6 mode 0',
    carrier: 36000,
    biphase: true,
    minLength: 20,
    maxLength: 20,
  },
  rc6_mode6a: {
    label: 'RC6 mode 6A',
    carrier: 36000,
    biphase: true,
    minLength: 28,
    maxLength: 36,
  },
  generic: {
    label: 'Generic',
    carrier: 38000,
    sof: [9000, 4500],
    words: [
      [560, 560],
      [560, 1690],
    ],
    eof: [560],
    minLength: 8,
    maxLength: 128,
  },
};

const FAMILIES = [
  { id: 'nec', label: 'NEC', protocols: ['nec'] },
  { id: 'sony', label: 'Sony SIRC', protocols: ['sony'] },
  { id: 'samsung', label: 'Samsung', protocols: ['samsung'] },
  { id: 'jvc', label: 'JVC', protocols: ['jvc'] },
  { id: 'panasonic', label: 'Panasonic', protocols: ['panasonic'] },
  { id: 'rc5', label: 'RC5', protocols: ['rc5'] },
  { id: 'rc6', label: 'RC6', protocols: ['rc6_mode0', 'rc6_mode6a'] },
  { id: 'generic', label: 'Generic', protocols: ['generic'] },
];

const RECEIVER_SIGNALS = Object.keys(PROTOCOL_META)
  .filter((id) => !PROTOCOL_META[id].biphase)
  .concat(Manchester.signalIds());

const COMPACT_FORMATS = {
  0x5000: 'rc5',
  0x5001: 'rc5x',
  0x6000: 'rc6mode0',
  0x6001: 'rc6mode6a',
};

function hexWord(value) {
  return Math.max(0, Math.round(value)).toString(16).toUpperCase().padStart(4, '0');
}

function bitsOf(value, count) {
  const bits = [];
  for (let i = count - 1; i >= 0; i -= 1) {
    bits.push((value >> i) & 1);
  }
  return bits;
}

function label(protocol) {
  const meta = PROTOCOL_META[protocol];
  if (meta && meta.label) {
    return meta.label;
  }
  return 'Unknown';
}

function familyOf(protocol) {
  for (let i = 0; i < FAMILIES.length; i += 1) {
    if (FAMILIES[i].protocols.indexOf(protocol) !== -1) {
      return FAMILIES[i].id;
    }
  }
  return null;
}

function familyIds() {
  return FAMILIES.map((family) => family.id);
}

function priorityOf(protocol) {
  const index = PROTOCOL_PRIORITY.indexOf(protocol);
  return index === -1 ? PROTOCOL_PRIORITY.length : index;
}

function near(value, target, ratio) {
  const delta = Math.abs(value - target);
  return delta <= target * ratio;
}

function compactCodeWords(words) {
  const code = words.slice(4);
  while (code.length > 2 && code[code.length - 1] === 0) {
    code.pop();
  }
  return code;
}

function rc5FromCompact(system, command, data, extended) {
  if (extended && data) {
    throw new Error('This RC5x code uses the extra data field, which the Homey IR profiles cannot send. Use the RC5 version of the code.');
  }
  if (system > 31) {
    throw new Error('The RC5 system value must be 0 to 31.');
  }
  if (command > 127) {
    throw new Error('The RC5 command value must be 0 to 127.');
  }
  const field = command > 63 ? 0 : 1;
  return {
    protocol: 'rc5',
    payload: [1, field, 0].concat(bitsOf(system, 5), bitsOf(command % 64, 6)),
  };
}

function rc6Mode0FromCompact(system, command) {
  if (system > 255) {
    throw new Error('The RC6 system value must be 0 to 255.');
  }
  if (command > 255) {
    throw new Error('The RC6 command value must be 0 to 255.');
  }
  return {
    protocol: 'rc6_mode0',
    payload: [0, 0, 0, 0].concat(bitsOf(system, 8), bitsOf(command, 8)),
  };
}

function rc6Mode6aFromCompact(customer, system, command) {
  if (command > 255) {
    throw new Error('The RC6 command value must be 0 to 255.');
  }
  if (system > 127) {
    throw new Error('The RC6 system value must be 0 to 127.');
  }
  if (customer > 0x7f && customer < 0x8000) {
    throw new Error('The RC6 customer value must be 0 to 127 or 32768 to 65535.');
  }
  if (customer >= 0x8000) {
    return {
      protocol: 'rc6_mode6a',
      payload: [1, 1, 0, 1].concat(
        bitsOf(customer, 16),
        [0],
        bitsOf(system, 7),
        bitsOf(command, 8)
      ),
    };
  }
  return {
    protocol: 'rc6_mode6a',
    payload: [1, 1, 0, 0].concat(
      bitsOf(customer, 8),
      [0],
      bitsOf(system, 7),
      bitsOf(command, 8)
    ),
  };
}

function parseCompact(words) {
  const format = words[0];
  const code = compactCodeWords(words);
  if (format === 0x5000 || format === 0x5001) {
    return rc5FromCompact(code[0] || 0, code[1] || 0, code[2] || 0, format === 0x5001);
  }
  if (format === 0x6000) {
    return rc6Mode0FromCompact(code[0] || 0, code[1] || 0);
  }
  return rc6Mode6aFromCompact(code[0] || 0, code[1] || 0, code[2] || 0);
}

function parsePronto(input) {
  const hex = String(input || '')
    .trim()
    .replace(/0x/gi, '')
    .replace(/,/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  if (hex.length < 6) {
    throw new Error('The Pronto Hex code is too short.');
  }
  const words = hex.map((part) => {
    const value = parseInt(part, 16);
    if (Number.isNaN(value) || value < 0) {
      throw new Error('The Pronto Hex code contains an invalid value.');
    }
    return value;
  });
  if (COMPACT_FORMATS[words[0]]) {
    const decoded = parseCompact(words);
    const built = timingsFromPayload(decoded.protocol, decoded.payload);
    return {
      compact: true,
      carrier: built.carrier,
      prontoFreq: Math.max(1, Math.round(1000000 / (built.carrier * 0.241246))),
      once: [],
      repeat: [],
      timings: built.timings,
      raw: words,
      protocol: decoded.protocol,
      payload: Payload.normalize(decoded.payload),
    };
  }
  if (words[0] === 0x0100) {
    throw new Error('Unmodulated Pronto Hex codes that start with 0100 cannot be sent by the Homey IR profiles.');
  }
  if (words[0] !== 0) {
    throw new Error('The Pronto Hex format ' + hexWord(words[0]) + ' is not supported, use 0000, 5000, 5001, 6000 or 6001.');
  }
  const prontoFreq = words[1];
  if (!prontoFreq) {
    throw new Error('The Pronto Hex carrier frequency is invalid.');
  }
  const carrier = Math.round(1000000 / (prontoFreq * 0.241246));
  if (carrier < 30000 || carrier > 45000) {
    throw new Error('The Pronto Hex carrier is outside the Homey IR range of 30000 to 45000 Hz.');
  }
  const oncePairs = words[2];
  const repeatPairs = words[3];
  const rest = words.slice(4);
  const needed = (oncePairs + repeatPairs) * 2;
  if (rest.length < needed) {
    throw new Error('The Pronto Hex burst pairs do not match the header.');
  }
  const once = rest.slice(0, oncePairs * 2);
  const repeat = rest.slice(oncePairs * 2, oncePairs * 2 + repeatPairs * 2);
  const sequence = once.length >= 2 ? once : repeat;
  if (sequence.length < 2) {
    throw new Error('The Pronto Hex code has no burst pairs.');
  }
  const timings = sequence.map((pulses) => Math.max(1, Math.round((pulses * 1000000) / carrier)));
  return {
    compact: false,
    carrier,
    prontoFreq,
    once,
    repeat,
    timings,
    raw: words,
  };
}

function stringifyPronto(carrier, timings) {
  const freq = Math.max(1, Math.round(1000000 / (carrier * 0.241246)));
  const units = timings.map((us) => Math.max(1, Math.round((us * carrier) / 1000000)));
  if (units.length % 2 === 1) {
    units.push(Math.max(1, Math.round((40000 * carrier) / 1000000)));
  }
  const pairs = Math.floor(units.length / 2);
  const header = [0, freq, pairs, 0];
  return header
    .concat(units)
    .map(hexWord)
    .join(' ');
}

function trimGap(timings) {
  const copy = timings.slice();
  while (copy.length && copy[copy.length - 1] >= 10000) {
    copy.pop();
  }
  return copy;
}

function classifyPair(mark, space, words) {
  let best = 0;
  let bestScore = Number.POSITIVE_INFINITY;
  for (let i = 0; i < words.length; i += 1) {
    const dm = Math.abs(mark - words[i][0]) / words[i][0];
    const ds = Math.abs(space - words[i][1]) / words[i][1];
    const score = dm + ds;
    if (score < bestScore) {
      bestScore = score;
      best = i;
    }
  }
  if (bestScore > 1.2) {
    return null;
  }
  return best;
}

function decodeWithMeta(timings, meta) {
  const data = trimGap(timings);
  if (data.length < 4) {
    return null;
  }
  if (!near(data[0], meta.sof[0], 0.35) || !near(data[1], meta.sof[1], 0.35)) {
    return null;
  }
  const bits = [];
  let index = 2;
  while (index < data.length) {
    if (index === data.length - 1) {
      break;
    }
    const mark = data[index];
    const space = data[index + 1];
    const bit = classifyPair(mark, space, meta.words);
    if (bit === null) {
      break;
    }
    bits.push(bit);
    index += 2;
  }
  if (bits.length < meta.minLength || bits.length > meta.maxLength) {
    return null;
  }
  return bits;
}

function decodeGeneric(timings) {
  const data = trimGap(timings);
  if (data.length < 6) {
    return null;
  }
  const pairs = [];
  for (let i = 2; i + 1 < data.length; i += 2) {
    pairs.push([data[i], data[i + 1]]);
  }
  if (pairs.length < 8) {
    return null;
  }
  const spaces = pairs.map((pair) => pair[1]).sort((a, b) => a - b);
  const shortSpace = spaces[Math.floor(spaces.length * 0.25)];
  const longSpace = spaces[Math.floor(spaces.length * 0.75)];
  if (longSpace / Math.max(1, shortSpace) < 1.6) {
    return null;
  }
  const threshold = (shortSpace + longSpace) / 2;
  const bits = pairs.map((pair) => (pair[1] >= threshold ? 1 : 0));
  return bits;
}

function identifyTimings(timings) {
  const data = trimGap(timings);
  const biphase = Manchester.decodeTimings(data);
  if (biphase) {
    return { protocol: biphase.protocol, payload: biphase.bits };
  }
  const candidates = [];
  Object.keys(PROTOCOL_META).forEach((id) => {
    const meta = PROTOCOL_META[id];
    if (id === 'generic' || meta.biphase) {
      return;
    }
    const bits = decodeWithMeta(data, meta);
    if (bits) {
      candidates.push({ protocol: id, payload: bits });
    }
  });
  candidates.sort((a, b) => priorityOf(a.protocol) - priorityOf(b.protocol));
  if (candidates.length) {
    return candidates[0];
  }
  const genericBits = decodeGeneric(data) || decodeWithMeta(data, PROTOCOL_META.generic);
  if (genericBits && genericBits.length >= 8) {
    return { protocol: 'generic', payload: genericBits };
  }
  return {
    protocol: null,
    payload: [],
  };
}

function timingsFromPayload(protocol, payload) {
  if (Manchester.isProtocol(protocol)) {
    return Manchester.timings(protocol, payload);
  }
  const meta = PROTOCOL_META[protocol] && !PROTOCOL_META[protocol].biphase
    ? PROTOCOL_META[protocol]
    : PROTOCOL_META.generic;
  const bits = Payload.normalize(payload);
  const timings = meta.sof.slice();
  bits.forEach((bit) => {
    const word = meta.words[bit ? 1 : 0] || meta.words[0];
    timings.push(word[0], word[1]);
  });
  meta.eof.forEach((value) => timings.push(value));
  return {
    carrier: meta.carrier,
    timings,
  };
}

function fromPronto(input) {
  const parsed = parsePronto(input);
  let protocol = parsed.protocol || null;
  let payload = Array.isArray(parsed.payload) ? parsed.payload : [];
  if (!protocol) {
    const identified = identifyTimings(parsed.timings);
    protocol = identified.protocol;
    payload = identified.payload;
  }
  return {
    type: 'prontohex',
    pronto: stringifyPronto(parsed.carrier, parsed.timings),
    carrier: parsed.carrier,
    timings: parsed.timings,
    protocol,
    payload: Payload.normalize(payload),
    rxSupported: Boolean(protocol && payload && payload.length),
  };
}

function fromLearn(protocol, payload) {
  const id = protocol && PROTOCOL_META[protocol] ? protocol : 'generic';
  const bits = Payload.normalize(payload);
  const built = timingsFromPayload(id, bits);
  return {
    type: 'prontohex',
    pronto: stringifyPronto(built.carrier, built.timings),
    carrier: built.carrier,
    timings: built.timings,
    protocol: id,
    payload: bits,
    rxSupported: true,
  };
}

function prontoFromLearn(protocol, payload) {
  const bits = Payload.normalize(payload);
  if (!bits.length) {
    return '';
  }
  const id = protocol && PROTOCOL_META[protocol] ? protocol : 'generic';
  const built = timingsFromPayload(id, bits);
  return stringifyPronto(built.carrier, built.timings);
}

function validatePronto(input) {
  return fromPronto(input);
}

module.exports = {
  PROTOCOL_PRIORITY,
  PROTOCOL_META,
  FAMILIES,
  RECEIVER_SIGNALS,
  label,
  familyOf,
  familyIds,
  priorityOf,
  parsePronto,
  stringifyPronto,
  identifyTimings,
  timingsFromPayload,
  fromPronto,
  fromLearn,
  prontoFromLearn,
  validatePronto,
};
