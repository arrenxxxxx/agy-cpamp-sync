// Local AGY protobuf metadata fields, based on the supplied sync prototype.
function readVarint(buf, offset) {
  let result = 0n;
  let shift = 0n;
  let pos = offset;
  while (pos < buf.length && shift < 70n) {
    const byte = buf[pos++];
    result |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return [result, pos];
    shift += 7n;
  }
  return [null, buf.length];
}

function eachField(buf, cb) {
  if (!buf || buf.length === 0) return;
  let pos = 0;
  while (pos < buf.length) {
    const [tag, nextPos] = readVarint(buf, pos);
    if (tag === null) throw Error('invalid metadata');
    pos = nextPos;
    const fieldNum = Number(tag >> 3n);
    const wireType = Number(tag & 7n);
    if (fieldNum <= 0) throw Error('invalid metadata');

    if (wireType === 0) {
      const [val, p2] = readVarint(buf, pos);
      if (val === null) throw Error('invalid metadata');
      pos = p2;
      cb(fieldNum, wireType, val);
    } else if (wireType === 1) {
      if (pos + 8 > buf.length) throw Error('invalid metadata');
      cb(fieldNum, wireType, buf.subarray(pos, pos + 8));
      pos += 8;
    } else if (wireType === 2) {
      const [lenBig, p2] = readVarint(buf, pos);
      if (lenBig === null) throw Error('invalid metadata');
      const len = Number(lenBig);
      if (!Number.isSafeInteger(len) || pos + len > buf.length) throw Error('invalid metadata');
      const slice = buf.subarray(p2, p2 + len);
      pos = p2 + len;
      cb(fieldNum, wireType, slice);
    } else if (wireType === 5) {
      if (pos + 4 > buf.length) throw Error('invalid metadata');
      cb(fieldNum, wireType, buf.subarray(pos, pos + 4));
      pos += 4;
    } else {
      throw Error('unsupported metadata');
    }
  }
}

function parseTimestampMs(buf) {
  let sec = 0n;
  let nanos = 0n;
  eachField(buf, (f, w, v) => {
    if (w !== 0) return;
    if (f === 1) sec = v;
    else if (f === 2) nanos = v;
  });
  if (sec <= 0n) return 0;
  const ms = Number(sec * 1000n + nanos / 1_000_000n);
  return ms > 1_577_836_800_000 && ms < 4_102_444_800_000 ? ms : 0;
}

function parseDurationMs(buf) {
  let sec = 0n;
  let nanos = 0n;
  eachField(buf, (f, w, v) => {
    if (w !== 0) return;
    if (f === 1) sec = v;
    else if (f === 2) nanos = v;
  });
  if (sec < 0n || nanos < 0n) return 0;
  return Math.max(0, Number(sec * 1000n + nanos / 1_000_000n));
}

function parseUsage(buf) {
  const u = {
    input: 0,
    output: 0,
    cacheCreation: 0,
    cacheRead: 0,
    reasoning: 0,
    text: 0,
    responseId: '',
  };
  eachField(buf, (f, w, v) => {
    if (w === 0) {
      const n = Number(v);
      if (!Number.isSafeInteger(n) || n < 0) return;
      if (f === 1) u.modelId = n;
      else if (f === 2) u.input = n;
      else if (f === 3) u.output = n;
      else if (f === 4) u.cacheCreation = n;
      else if (f === 5) u.cacheRead = n;
      else if (f === 9) u.reasoning = n;
      else if (f === 10) u.text = n;
    } else if (w === 2 && f === 11) {
      u.responseId = Buffer.from(v).toString('utf8').trim();
    }
  });
  return u;
}

function hasTokens(u) {
  return Boolean(u && (u.input > 0 || u.output > 0 || u.cacheRead > 0 || u.cacheCreation > 0 || u.reasoning > 0 || u.text > 0));
}

function parseStepMeta(buf) {
  const step = { startMs: 0, firstMs: 0, endMs: 0, usage: null, genIdx: null };
  eachField(buf, (f, w, v) => {
    if (w !== 2) return;
    if (f === 1) step.startMs = parseTimestampMs(v);
    else if (f === 6) step.firstMs = parseTimestampMs(v);
    else if (f === 7) step.endMs = parseTimestampMs(v);
    else if (f === 9) step.usage = parseUsage(v);
    else if (f === 20) {
      eachField(v, (sf, sw, sv) => {
        if (sf === 3 && sw === 0) step.genIdx = Number(sv);
      });
    }
  });
  return step;
}

function parseGenMeta(buf) {
  const gen = {
    usage: null,
    genTsMs: 0,
    ttftMs: 0,
    streamMs: 0,
    servedModel: '',
    requestedModel: '',
    displayName: '',
    fallbackModel: '',
    lastStepIndex: null,
    stepIndices: [],
    genUuid: '',
  };

  eachField(buf, (f, w, v) => {
    if (f === 1 && w === 2) {
      eachField(v, (sf, sw, sv) => {
        if (sf === 3 && sw === 0) gen.modelId = Number(sv);
        else if (sf === 4 && sw === 2) gen.usage = parseUsage(sv);
        else if (sf === 9 && sw === 2) {
          eachField(sv, (tf, tw, tv) => {
            if (tf === 4 && tw === 2) gen.genTsMs = parseTimestampMs(tv);
          });
        } else if (sf === 11 && sw === 2) gen.ttftMs = parseDurationMs(sv);
        else if (sf === 12 && sw === 2) gen.streamMs = parseDurationMs(sv);
        else if (sf === 19 && sw === 2) gen.servedModel = Buffer.from(sv).toString('utf8').trim();
        else if (sf === 20 && sw === 2) {
          let k = '';
          let val = '';
          eachField(sv, (kf, kw, kvv) => {
            if (kw !== 2) return;
            if (kf === 1) k = Buffer.from(kvv).toString('utf8');
            else if (kf === 2) val = Buffer.from(kvv).toString('utf8');
          });
          if (k === 'last_step_index' && /^\d+$/.test(val)) gen.lastStepIndex = Number(val);
        } else if (sf === 21 && sw === 2) gen.displayName = Buffer.from(sv).toString('utf8').trim();
        else if (sf === 22 && sw === 2) gen.fallbackModel = Buffer.from(sv).toString('utf8').trim();
      });
    } else if (f === 2) {
      if (w === 0) {
        gen.stepIndices.push(Number(v));
      } else if (w === 2) {
        let p = 0;
        while (p < v.length) {
          const [idxVal, nextP] = readVarint(v, p);
          if (idxVal === null) break;
          gen.stepIndices.push(Number(idxVal));
          p = nextP;
        }
      }
    } else if (f === 3 && w === 2) {
      eachField(v, (sf, sw, sv) => {
        if (sf === 28 && sw === 2) gen.requestedModel = Buffer.from(sv).toString('utf8').trim();
      });
    } else if (f === 4 && w === 2) {
      gen.genUuid = Buffer.from(v).toString('utf8').trim();
    }
  });

  return gen;
}

function extractReasoningEffort(displayName, ...rawModelIds) {
  const mapEffort = (val) => {
    const v = val.toLowerCase();
    if (v === 'extra') return 'xhigh';
    return v;
  };

  const fromDisplay = /\((minimal|low|medium|high|extra|xhigh|max)\)/i.exec(displayName || '');
  if (fromDisplay) return mapEffort(fromDisplay[1]);

  for (const id of rawModelIds) {
    const fromModel = /-(?:tiered-)?(minimal|low|medium|high|extra|xhigh|max)$/i.exec(id || '');
    if (fromModel) return mapEffort(fromModel[1]);
  }
  return '';
}


export { parseStepMeta, parseGenMeta, hasTokens, extractReasoningEffort };
