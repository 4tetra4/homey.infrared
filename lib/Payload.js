'use strict';

function normalize(payload) {
  if (!payload) {
    return [];
  }
  return Array.from(payload).map((bit) => (bit ? 1 : 0));
}

function toKey(protocol, payload) {
  return String(protocol || 'unknown') + ':' + normalize(payload).join('');
}

function equal(left, right) {
  const a = normalize(left);
  const b = normalize(right);
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}

function toString(payload) {
  return normalize(payload).join('');
}

function fromString(text) {
  const raw = String(text || '').replace(/[^01]/g, '');
  const bits = [];
  for (let i = 0; i < raw.length; i += 1) {
    bits.push(raw[i] === '1' ? 1 : 0);
  }
  return bits;
}

function hamming(left, right) {
  const a = normalize(left);
  const b = normalize(right);
  if (a.length !== b.length) {
    return Number.POSITIVE_INFINITY;
  }
  let distance = 0;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) {
      distance += 1;
    }
  }
  return distance;
}

function similarWithin(left, right, maxFlips) {
  const allowed = Math.max(0, Math.floor(Number(maxFlips) || 0));
  if (allowed === 0) {
    return equal(left, right);
  }
  if (equal(left, right)) {
    return true;
  }
  const a = normalize(left);
  const b = normalize(right);
  if (!a.length || !b.length) {
    return false;
  }
  if (a.length === b.length) {
    return hamming(a, b) <= allowed;
  }
  const n = Math.min(a.length, b.length);
  if (n < 8) {
    return false;
  }
  let mismatch = 0;
  for (let i = 0; i < n; i += 1) {
    if (a[i] !== b[i]) {
      mismatch += 1;
    }
  }
  return mismatch <= allowed;
}

function similar(left, right) {
  return similarWithin(left, right, 2);
}

module.exports = {
  normalize,
  toKey,
  equal,
  toString,
  fromString,
  hamming,
  similar,
  similarWithin,
};
