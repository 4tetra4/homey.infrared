'use strict';

const Payload = require('./Payload');

const HIGH = 1;
const LOW = 0;
const UNIT_TOLERANCE = 0.4;
const GAP_THRESHOLD = 10000;
const LEADER = [HIGH, HIGH, HIGH, HIGH, HIGH, HIGH, LOW, LOW];

const RC5_WORDS = [[1, 1], [1, 2], [2, 1], [2, 2]];
const RC6_WORDS = [[1, 1], [1, 2], [2, 1], [2, 2], [1, 3], [2, 3], [3, 1], [3, 2]];

const PROTOCOLS = {
  rc5: {
    id: 'rc5',
    kind: 'rc5',
    label: 'RC5',
    family: 'rc5',
    carrier: 36000,
    unit: 889,
    lengths: [14],
  },
  rc6_mode0: {
    id: 'rc6_mode0',
    kind: 'rc6',
    mode: 0,
    label: 'RC6 mode 0',
    family: 'rc6',
    carrier: 36000,
    unit: 444,
    lengths: [20],
  },
  rc6_mode6a: {
    id: 'rc6_mode6a',
    kind: 'rc6',
    mode: 6,
    label: 'RC6 mode 6A',
    family: 'rc6',
    carrier: 36000,
    unit: 444,
    lengths: [28, 36],
  },
};

const SIGNALS = {
  rc5: { id: 'rc5', protocol: 'rc5', words: RC5_WORDS, sofUnits: 1 },
  rc5x: { id: 'rc5x', protocol: 'rc5', words: RC5_WORDS, sofUnits: 2 },
  rc6_mode0: { id: 'rc6_mode0', protocol: 'rc6_mode0', words: RC6_WORDS, sofUnits: 14 },
  rc6_mode6a: { id: 'rc6_mode6a', protocol: 'rc6_mode6a', words: RC6_WORDS, sofUnits: 13 },
};

const PRIORITY = ['rc6_mode6a', 'rc6_mode0', 'rc5'];

function isProtocol(id) {
  return Boolean(id && PROTOCOLS[id]);
}

function isSignal(id) {
  return Boolean(id && SIGNALS[id]);
}

function protocolIds() {
  return Object.keys(PROTOCOLS);
}

function signalIds() {
  return Object.keys(SIGNALS);
}

function familyOf(id) {
  return isProtocol(id) ? PROTOCOLS[id].family : null;
}

function label(id) {
  return isProtocol(id) ? PROTOCOLS[id].label : '';
}

function protocolOfSignal(signalId) {
  return isSignal(signalId) ? SIGNALS[signalId].protocol : null;
}

function lengthsOf(id) {
  return isProtocol(id) ? PROTOCOLS[id].lengths.slice() : [];
}

function hasValidLength(proto, length) {
  return proto.lengths.indexOf(length) !== -1;
}

function modeBits(mode) {
  return [(mode >> 2) & 1, (mode >> 1) & 1, mode & 1];
}

function toggleIndex(protocolId, bits) {
  const proto = PROTOCOLS[protocolId];
  if (!proto) {
    return -1;
  }
  if (proto.kind === 'rc5') {
    return 2;
  }
  if (proto.mode === 0) {
    return 3;
  }
  return 4 + (bits.length - 20);
}

function structuralError(protocolId, payload) {
  const proto = PROTOCOLS[protocolId];
  const bits = Payload.normalize(payload);
  if (!proto) {
    return 'Unknown biphase protocol';
  }
  if (!hasValidLength(proto, bits.length)) {
    return proto.label + ' expects ' + proto.lengths.join(' or ') + ' bits, this code has ' + bits.length + ' bits';
  }
  if (proto.kind === 'rc5') {
    if (bits[0] !== 1) {
      return 'RC5 codes start with the start bit 1, for example 3001 for address 0 and command 1';
    }
    return null;
  }
  const expected = modeBits(proto.mode);
  for (let i = 0; i < expected.length; i += 1) {
    if (bits[i] !== expected[i]) {
      return proto.label + ' codes start with the mode bits ' + expected.join('');
    }
  }
  return null;
}

function normalize(protocolId, payload) {
  const bits = Payload.normalize(payload);
  const proto = PROTOCOLS[protocolId];
  if (!proto || !hasValidLength(proto, bits.length)) {
    return bits;
  }
  bits[toggleIndex(protocolId, bits)] = 0;
  return bits;
}

function matchBits(protocolId, payload) {
  return isProtocol(protocolId) ? normalize(protocolId, payload) : Payload.normalize(payload);
}

function toggleOf(protocolId, payload) {
  const bits = Payload.normalize(payload);
  const proto = PROTOCOLS[protocolId];
  if (!proto || !hasValidLength(proto, bits.length)) {
    return null;
  }
  return bits[toggleIndex(protocolId, bits)];
}

function pairFor(proto, bit) {
  if (proto.kind === 'rc5') {
    return bit ? [LOW, HIGH] : [HIGH, LOW];
  }
  return bit ? [HIGH, LOW] : [LOW, HIGH];
}

function frameHalfBits(protocolId, bits) {
  const proto = PROTOCOLS[protocolId];
  const out = [];
  if (proto.kind === 'rc5') {
    bits.forEach((bit) => {
      out.push.apply(out, pairFor(proto, bit));
    });
    return out;
  }
  out.push.apply(out, LEADER);
  out.push(HIGH, LOW);
  for (let i = 0; i < 3; i += 1) {
    out.push.apply(out, pairFor(proto, bits[i]));
  }
  if (bits[3]) {
    out.push(HIGH, HIGH, LOW, LOW);
  } else {
    out.push(LOW, LOW, HIGH, HIGH);
  }
  for (let i = 4; i < bits.length; i += 1) {
    out.push.apply(out, pairFor(proto, bits[i]));
  }
  return out;
}

function visibleHalfBits(protocolId, bits) {
  const full = frameHalfBits(protocolId, bits);
  return PROTOCOLS[protocolId].kind === 'rc5' ? full.slice(1) : full;
}

function frameLength(proto, logicalLength) {
  if (proto.kind === 'rc5') {
    return logicalLength * 2;
  }
  return 20 + (logicalLength - 4) * 2;
}

function fitLength(proto, stream) {
  for (let i = 0; i < proto.lengths.length; i += 1) {
    const total = frameLength(proto, proto.lengths[i]);
    if (stream.length === total) {
      return stream;
    }
    if (stream.length === total - 1) {
      return stream.concat([LOW]);
    }
  }
  return null;
}

function readPair(proto, stream, index) {
  const first = stream[index];
  const second = stream[index + 1];
  if (first === undefined || second === undefined || first === second) {
    return null;
  }
  if (proto.kind === 'rc5') {
    return first === LOW ? 1 : 0;
  }
  return first === HIGH ? 1 : 0;
}

function decodeVisible(protocolId, visible) {
  const proto = PROTOCOLS[protocolId];
  if (!proto) {
    return null;
  }
  const stream = fitLength(proto, proto.kind === 'rc5' ? [LOW].concat(visible) : visible.slice());
  if (!stream) {
    return null;
  }
  const bits = [];
  let position = 0;
  if (proto.kind === 'rc5') {
    while (position < stream.length) {
      const bit = readPair(proto, stream, position);
      if (bit === null) {
        return null;
      }
      bits.push(bit);
      position += 2;
    }
    if (bits[0] !== 1) {
      return null;
    }
  } else {
    for (let i = 0; i < LEADER.length; i += 1) {
      if (stream[i] !== LEADER[i]) {
        return null;
      }
    }
    position = LEADER.length;
    if (readPair(proto, stream, position) !== 1) {
      return null;
    }
    position += 2;
    let mode = 0;
    for (let i = 0; i < 3; i += 1) {
      const bit = readPair(proto, stream, position);
      if (bit === null) {
        return null;
      }
      mode = mode * 2 + bit;
      bits.push(bit);
      position += 2;
    }
    if (mode !== proto.mode) {
      return null;
    }
    const trailer = stream.slice(position, position + 4).join('');
    if (trailer === '1100') {
      bits.push(1);
    } else if (trailer === '0011') {
      bits.push(0);
    } else {
      return null;
    }
    position += 4;
    while (position < stream.length) {
      const bit = readPair(proto, stream, position);
      if (bit === null) {
        return null;
      }
      bits.push(bit);
      position += 2;
    }
  }
  if (!hasValidLength(proto, bits.length)) {
    return null;
  }
  return {
    protocol: protocolId,
    bits,
    toggle: bits[toggleIndex(protocolId, bits)],
  };
}

function toRuns(stream) {
  const runs = [];
  stream.forEach((level) => {
    if (runs.length && runs[runs.length - 1].level === level) {
      runs[runs.length - 1].units += 1;
    } else {
      runs.push({ level, units: 1 });
    }
  });
  return runs;
}

function wordIndex(words, spaceUnits, markUnits) {
  for (let i = 0; i < words.length; i += 1) {
    if (words[i][0] === spaceUnits && words[i][1] === markUnits) {
      return i;
    }
  }
  return -1;
}

function wordIndices(rawFrame, words) {
  const frame = Array.from(rawFrame || []).map((value) => Number(value));
  if (!frame.length) {
    return null;
  }
  if (frame.some((value) => !Number.isInteger(value) || value < 0 || value >= words.length)) {
    return null;
  }
  return frame;
}

function sofHalfBits(signalId) {
  const signal = SIGNALS[signalId];
  const proto = PROTOCOLS[signal.protocol];
  const bits = new Array(proto.lengths[0]).fill(0);
  if (proto.kind === 'rc5') {
    bits[0] = 1;
    bits[1] = signal.sofUnits === 1 ? 1 : 0;
  } else {
    modeBits(proto.mode).forEach((bit, index) => {
      bits[index] = bit;
    });
  }
  return visibleHalfBits(signal.protocol, bits).slice(0, signal.sofUnits);
}

function decodeWords(signalId, rawFrame) {
  const signal = SIGNALS[signalId];
  if (!signal) {
    return null;
  }
  const indices = wordIndices(rawFrame, signal.words);
  if (!indices) {
    return null;
  }
  const units = [];
  for (let i = 0; i < indices.length; i += 1) {
    const word = signal.words[indices[i]];
    for (let s = 0; s < word[0]; s += 1) {
      units.push(LOW);
    }
    for (let m = 0; m < word[1]; m += 1) {
      units.push(HIGH);
    }
  }
  const result = decodeVisible(signal.protocol, sofHalfBits(signalId).concat(units));
  if (!result) {
    return null;
  }
  result.signal = signalId;
  result.words = indices.length;
  return result;
}

function encodeFrame(protocolId, payload, toggle) {
  const proto = PROTOCOLS[protocolId];
  if (!proto) {
    return null;
  }
  const bits = Payload.normalize(payload);
  if (!hasValidLength(proto, bits.length)) {
    return null;
  }
  if (toggle === 0 || toggle === 1) {
    bits[toggleIndex(protocolId, bits)] = toggle;
  }
  if (proto.kind === 'rc5') {
    bits[0] = 1;
  } else {
    modeBits(proto.mode).forEach((bit, index) => {
      bits[index] = bit;
    });
  }
  const signalId = proto.kind === 'rc5' ? (bits[1] ? 'rc5' : 'rc5x') : protocolId;
  const signal = SIGNALS[signalId];
  const data = visibleHalfBits(protocolId, bits).slice(signal.sofUnits);
  if (data.length && data[data.length - 1] === LOW) {
    data.pop();
  }
  const runs = toRuns(data);
  if (!runs.length || runs[0].level !== LOW || runs.length % 2 !== 0) {
    return null;
  }
  const indices = [];
  for (let i = 0; i < runs.length; i += 2) {
    const index = wordIndex(signal.words, runs[i].units, runs[i + 1].units);
    if (index < 0) {
      return null;
    }
    indices.push(index);
  }
  return {
    signal: signalId,
    protocol: protocolId,
    bits,
    toggle: bits[toggleIndex(protocolId, bits)],
    words: indices.length,
    frame: indices,
  };
}

function timings(protocolId, payload) {
  const proto = PROTOCOLS[protocolId];
  const bits = Payload.normalize(payload);
  const visible = visibleHalfBits(protocolId, bits);
  if (visible.length && visible[visible.length - 1] === LOW) {
    visible.pop();
  }
  return {
    carrier: proto.carrier,
    timings: toRuns(visible).map((run) => run.units * proto.unit),
  };
}

function trimGap(values) {
  const copy = Array.from(values || []).map((value) => Number(value));
  while (copy.length && copy[copy.length - 1] >= GAP_THRESHOLD) {
    copy.pop();
  }
  return copy;
}

function decodeTimings(values) {
  const data = trimGap(values);
  if (data.length < 3) {
    return null;
  }
  for (let p = 0; p < PRIORITY.length; p += 1) {
    const protocolId = PRIORITY[p];
    const proto = PROTOCOLS[protocolId];
    const visible = [];
    let ok = true;
    for (let i = 0; i < data.length && ok; i += 1) {
      const value = data[i];
      const units = Math.round(value / proto.unit);
      if (!Number.isFinite(value) || units < 1 || Math.abs(value - units * proto.unit) > proto.unit * UNIT_TOLERANCE) {
        ok = false;
        break;
      }
      const level = i % 2 === 0 ? HIGH : LOW;
      for (let k = 0; k < units; k += 1) {
        visible.push(level);
      }
    }
    if (!ok) {
      continue;
    }
    if (visible.length && visible[visible.length - 1] === LOW) {
      visible.pop();
    }
    const result = decodeVisible(protocolId, visible);
    if (result) {
      return result;
    }
  }
  return null;
}

function valueOf(bits, start, count) {
  let result = 0;
  for (let i = 0; i < count; i += 1) {
    result = result * 2 + (bits[start + i] ? 1 : 0);
  }
  return result;
}

function hex(number, digits) {
  return number.toString(16).toUpperCase().padStart(digits, '0');
}

function describe(protocolId, payload) {
  const proto = PROTOCOLS[protocolId];
  const bits = Payload.normalize(payload);
  if (!proto || !hasValidLength(proto, bits.length)) {
    return '';
  }
  if (proto.kind === 'rc5') {
    const field = bits[1];
    const command = valueOf(bits, 8, 6) + (field ? 0 : 64);
    return 'RC5' + (field ? '' : ' extended') + ', address ' + valueOf(bits, 3, 5) + ', command ' + command + ', toggle ' + bits[2];
  }
  if (proto.mode === 0) {
    return 'RC6 mode 0, address ' + valueOf(bits, 4, 8) + ', command ' + valueOf(bits, 12, 8) + ', toggle ' + bits[3];
  }
  const customerBits = bits.length - 20;
  const base = 4 + customerBits;
  return 'RC6 mode 6A, customer ' + hex(valueOf(bits, 4, customerBits), customerBits / 4)
    + ', address ' + valueOf(bits, base + 1, 7)
    + ', command ' + valueOf(bits, base + 8, 8)
    + ', toggle ' + bits[base]
    + (bits[3] ? ', trailer 1' : '');
}

module.exports = {
  PROTOCOLS,
  SIGNALS,
  PRIORITY,
  isProtocol,
  isSignal,
  protocolIds,
  signalIds,
  familyOf,
  label,
  lengthsOf,
  protocolOfSignal,
  toggleIndex,
  toggleOf,
  structuralError,
  normalize,
  matchBits,
  decodeWords,
  encodeFrame,
  decodeTimings,
  timings,
  describe,
};
