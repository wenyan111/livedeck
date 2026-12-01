/**
 * 微软 Edge Read Aloud 的 Sec-MS-GEC 令牌生成。
 *
 * 2024 年起微软给这个免费端点加了鉴权，裸连会 403。令牌是「Windows 文件时间戳
 * 向下取整到 5 分钟 + 固定 client token」经一套改造过的 SHA256 + CS64 哈希得到，
 * 结果形如 `CS64(16 hex)-SHA256(64 hex)`。
 *
 * 这套哈希不是标准 SHA256（常数和初始状态被改过，还多一个 CS64），所以不能直接用
 * node:crypto。这里移植自 edge-tts 官方 Python 实现（rany2/edge-tts, src/edge_tts/drm.py），
 * 已用固定时间戳与官方输出逐字节比对通过。
 *
 * 用 BigInt 而不是 number：`e * 0x100000001` 这种 32 位重复的乘法会超过 2^53，
 * 用 number 会丢精度，Python 的任意精度整数则不会。
 */

const MASK = (1n << 32n) - 1n
const WIN_EPOCH = 11644473600
const S_TO_NS = 1e9
const TRUSTED_CLIENT_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4'

const SHA256_INITIAL = [
  0x6a09e667n,
  0xbb67ae85n,
  0x3c6ef372n,
  0xa54ff53an,
  0x510e527fn,
  0x9b05688cn,
  0x1f83d9abn,
  0x5be0cd19n,
]

const SHA256_STATE = [
  0xfd9fbea2n,
  0x91243ce7n,
  0xbe499094n,
  0xcd2e1e0an,
  0x6c006f49n,
  0x04bd35abn,
  0xfeb0a7e4n,
  0x03effbd2n,
]

const SHA256_SCHEDULE = [
  0xeb24bf9en,
  0x1558691fn,
  0xa0c09ee2n,
  0x0cfa32ban,
  0xa622ee8cn,
  0xd1dd9491n,
  0xc0dd25a0n,
  0xf9e70ab6n,
  0xf0c31573n,
  0x7058ce4en,
  0x7188e606n,
  0x00e5ab33n,
  0xd258b060n,
  0x72766564n,
]

const ROUND_CONSTANTS = [
  0x428a2f98n,
  0x71374491n,
  0xb5c0fbcfn,
  0xe9b5dba5n,
  0x3956c25bn,
  0x59f111f1n,
  0x923f82a4n,
  0xab1c5ed5n,
  0xd807aa98n,
  0x12835b01n,
  0x243185ben,
  0x550c7dc3n,
  0x72be5d74n,
  0x80deb1fen,
  0x9bdc06a7n,
  0xc19bf174n,
  0xe49b69c1n,
  0xefbe4786n,
  0x0fc19dc6n,
  0x240ca1ccn,
  0x2de92c6fn,
  0x4a7484aan,
  0x5cb0a9dcn,
  0x76f988dan,
  0x983e5152n,
  0xa831c66dn,
  0xb00327c8n,
  0xbf597fc7n,
  0xc6e00bf3n,
  0xd5a79147n,
  0x06ca6351n,
  0x14292967n,
  0x27b70a85n,
  0x2e1b2138n,
  0x4d2c6dfcn,
  0x53380d13n,
  0x650a7354n,
  0x766a0abbn,
  0x81c2c92en,
  0x92722c85n,
  0xa2bfe8a1n,
  0xa81a664bn,
  0xc24b8b70n,
  0xc76c51a3n,
  0xd192e819n,
  0xd6990624n,
  0xf40e3585n,
  0x106aa070n,
  0x19a4c116n,
  0x1e376c08n,
  0x2748774cn,
  0x34b0bcb5n,
  0x391c0cb3n,
  0x4ed8aa4an,
  0x5b9cca4fn,
  0x682e6ff3n,
  0x748f82een,
  0x78a5636fn,
  0x84c87814n,
  0x8cc70208n,
  0x90befffan,
  0xa4506cebn,
  0xbef9a3f7n,
  0xc67178f2n,
]

const SHA256_ADJUSTMENT = 0xc9dc06a7n
const BLOCK_CONSTANTS = [
  ...ROUND_CONSTANTS.slice(0, 14),
  SHA256_ADJUSTMENT,
  ...ROUND_CONSTANTS.slice(15),
]
const SIGMA0_ADJUSTMENT = 0x059c0b80n
const SIGMA1_ADJUSTMENT = 0x000b92c0n

const CS64_COEFFICIENTS: [bigint, bigint][] = [
  [0xe82e91b1n, 0xb32700d0n],
  [0x44de24c6n, 0x88dff51dn],
  [0x3beb65bcn, 0x29514038n],
  [0xc89c5933n, 0xb328cbdfn],
  [0x8d1ec211n, 0xd405b4d5n],
  [0x314ef5d5n, 0x26e55f3cn],
  [0xe92491b1n, 0x607801c6n],
  [0xf0a5b9d5n, 0x82b2c1fbn],
  [0x06064cf3n, 0xfa51a3dan],
  [0xda79fa60n, 0x207cc464n],
  [0xbed20560n, 0x3c3c74f3n],
  [0x89f9c9f8n, 0xd2d14b61n],
  [0x35fa38c6n, 0xbb04a2c1n],
  [0xcb49e3c6n, 0xc5626167n],
]
const CS64_FACTOR = 0x82893933n
const CS64_ADJUSTMENT0 = 0xf2f90b1an
const CS64_ADJUSTMENT1 = 0x0b1a0000n

type Bytes = number[]

const rol16 = (value: bigint): bigint => ((value << 16n) | (value >> 16n)) & MASK
const sigma0 = (value: bigint): bigint =>
  ((value >> 7n) ^ (value << 25n) ^ (value >> 18n) ^ (value << 14n) ^ (value >> 3n)) & MASK
const sigma1 = (value: bigint): bigint =>
  ((value >> 17n) ^ (value << 15n) ^ (value >> 19n) ^ (value << 13n) ^ (value >> 10n)) & MASK

function sha256Rounds(state: bigint[], words: bigint[], firstRound = 0): bigint[] {
  let [a, b, c, d, e, f, g, h] = state
  const constants = firstRound === 14 ? BLOCK_CONSTANTS : ROUND_CONSTANTS
  const aligned = Math.min(64, Math.floor((firstRound + 7) / 8) * 8)
  const bigSigma1 = (x: bigint) => (x >> 6n) ^ (x >> 11n) ^ (x >> 25n)
  const bigSigma0 = (x: bigint) => (x >> 2n) ^ (x >> 13n) ^ (x >> 22n)

  for (let i = firstRound; i < aligned; i++) {
    const t1 =
      (h + bigSigma1(e * 0x100000001n) + (g ^ (e & (f ^ g))) + constants[i] + words[i]) & MASK
    const t2 = (bigSigma0(a * 0x100000001n) + ((a & b) | (c & (a | b)))) & MASK
    ;[a, b, c, d, e, f, g, h] = [(t1 + t2) & MASK, a, b, c, (d + t1) & MASK, e, f, g]
  }

  // 每 8 轮工作组名回到原顺序，展开写成固定 8 步，避免每轮搬 8 个变量
  for (let i = aligned; i < 64; i += 8) {
    let t1 =
      (h + bigSigma1(e * 0x100000001n) + (g ^ (e & (f ^ g))) + constants[i] + words[i]) & MASK
    d = (d + t1) & MASK
    h = (t1 + bigSigma0(a * 0x100000001n) + ((a & b) | (c & (a | b)))) & MASK

    t1 =
      (g + bigSigma1(d * 0x100000001n) + (f ^ (d & (e ^ f))) + constants[i + 1] + words[i + 1]) &
      MASK
    c = (c + t1) & MASK
    g = (t1 + bigSigma0(h * 0x100000001n) + ((h & a) | (b & (h | a)))) & MASK

    t1 =
      (f + bigSigma1(c * 0x100000001n) + (e ^ (c & (d ^ e))) + constants[i + 2] + words[i + 2]) &
      MASK
    b = (b + t1) & MASK
    f = (t1 + bigSigma0(g * 0x100000001n) + ((g & h) | (a & (g | h)))) & MASK

    t1 =
      (e + bigSigma1(b * 0x100000001n) + (d ^ (b & (c ^ d))) + constants[i + 3] + words[i + 3]) &
      MASK
    a = (a + t1) & MASK
    e = (t1 + bigSigma0(f * 0x100000001n) + ((f & g) | (h & (f | g)))) & MASK

    t1 =
      (d + bigSigma1(a * 0x100000001n) + (c ^ (a & (b ^ c))) + constants[i + 4] + words[i + 4]) &
      MASK
    h = (h + t1) & MASK
    d = (t1 + bigSigma0(e * 0x100000001n) + ((e & f) | (g & (e | f)))) & MASK

    t1 =
      (c + bigSigma1(h * 0x100000001n) + (b ^ (h & (a ^ b))) + constants[i + 5] + words[i + 5]) &
      MASK
    g = (g + t1) & MASK
    c = (t1 + bigSigma0(d * 0x100000001n) + ((d & e) | (f & (d | e)))) & MASK

    t1 =
      (b + bigSigma1(g * 0x100000001n) + (a ^ (g & (h ^ a))) + constants[i + 6] + words[i + 6]) &
      MASK
    f = (f + t1) & MASK
    b = (t1 + bigSigma0(c * 0x100000001n) + ((c & d) | (e & (c | d)))) & MASK

    t1 =
      (a + bigSigma1(f * 0x100000001n) + (h ^ (f & (g ^ h))) + constants[i + 7] + words[i + 7]) &
      MASK
    e = (e + t1) & MASK
    a = (t1 + bigSigma0(b * 0x100000001n) + ((b & c) | (d & (b | c)))) & MASK
  }
  return [a, b, c, d, e, f, g, h]
}

function expandSchedule(words: bigint[], firstWord = 16): void {
  for (let i = firstWord; i < 64; i++) {
    const x = words[i - 2]
    const y = words[i - 15]
    words.push((sigma1(x) + words[i - 7] + sigma0(y) + words[i - 16]) & MASK)
  }
}

function sha256Init(data: Bytes): bigint[] {
  const words: bigint[] = Array(14).fill(0n)
  words.push((BigInt(data[0]) << 16n) | (BigInt(data[1]) << 8n) | BigInt(data[2]))
  words.push(
    (BigInt(data[3]) << 24n) | (BigInt(data[4]) << 16n) | (BigInt(data[5]) << 8n) | BigInt(data[6]),
  )
  for (let i = 16; i < 30; i++) {
    let value = SHA256_SCHEDULE[i - 16]
    if (i - 2 >= 14)
      value += i === 16 ? sigma1(words[i - 2]) ^ SIGMA1_ADJUSTMENT : sigma1(words[i - 2])
    if (i - 7 >= 14) value += words[i - 7]
    if (i - 15 >= 14) {
      value += i === 29 ? sigma0(words[i - 15]) ^ SIGMA0_ADJUSTMENT : sigma0(words[i - 15])
    }
    words.push(value & MASK)
  }
  words.push(
    (sigma1(words[28]) +
      words[23] +
      sigma0(words[15]) +
      words[14] +
      SHA256_ADJUSTMENT -
      ROUND_CONSTANTS[14]) &
      MASK,
  )
  expandSchedule(words, 31)
  const working = sha256Rounds(SHA256_STATE, words, 14)
  return SHA256_INITIAL.map((x, i) => (x + working[i]) & MASK)
}

function sha256Digest(data: Bytes): bigint[] {
  if (data.length < 7) throw new Error('Sec-MS-GEC salt too short')
  const length = 57 + data.length
  const padded: Bytes = [...data.slice(7), 0x80, ...Array((((55 - length) % 64) + 64) % 64).fill(0)]
  const bits = BigInt(length * 8)
  for (let i = 7; i >= 0; i--) padded.push(Number((bits >> BigInt(i * 8)) & 0xffn))

  let state = sha256Init(data.slice(0, 7))
  for (let offset = 0; offset < padded.length; offset += 64) {
    const words: bigint[] = []
    for (let i = 0; i < 16; i++) {
      words.push(
        (BigInt(padded[offset + i * 4]) << 24n) |
          (BigInt(padded[offset + i * 4 + 1]) << 16n) |
          (BigInt(padded[offset + i * 4 + 2]) << 8n) |
          BigInt(padded[offset + i * 4 + 3]),
      )
    }
    expandSchedule(words)
    const working = sha256Rounds(state, words)
    state = state.map((x, i) => (x + working[i]) & MASK)
  }
  return state
}

function wordsLe4Even(data: Bytes): bigint[] {
  const padded = [...data, ...Array(((-data.length % 4) + 4) % 4).fill(0)]
  const words: bigint[] = []
  for (let i = 0; i < padded.length; i += 4) {
    words.push(
      (BigInt(padded[i]) |
        (BigInt(padded[i + 1]) << 8n) |
        (BigInt(padded[i + 2]) << 16n) |
        (BigInt(padded[i + 3]) << 24n)) &
        MASK,
    )
  }
  if (words.length % 2) words.push(0n)
  return words
}

function cs64Digest(data: Bytes, digest: bigint[]): [bigint, bigint] {
  // Python 用 struct.unpack_from("<II", digest) 小端读 SHA256 的前 8 字节
  const swap32 = (v: bigint) =>
    ((v & 0xffn) << 24n) | ((v & 0xff00n) << 8n) | ((v >> 8n) & 0xff00n) | ((v >> 24n) & 0xffn)
  const keyA = swap32(digest[0]) | 1n
  const keyB = swap32(digest[1]) | 1n
  const factors = [(keyA * CS64_FACTOR) & MASK, (keyB * CS64_FACTOR) & MASK]
  const terms = CS64_COEFFICIENTS.map(([coefficient], i) => (coefficient * factors[i % 2]) & MASK)
  const offsets = CS64_COEFFICIENTS.map(([, offset]) => offset)

  wordsLe4Even([0, ...data]).forEach((word, index) => {
    let term = (word * (index % 2 === 0 ? keyA : keyB)) & MASK
    let offset = (rol16(word) * (index % 2 === 0 ? 0xef0569fbn : 0xc31713dbn)) & MASK
    if (index === 0) {
      term = (term + CS64_ADJUSTMENT0 * factors[0]) & MASK
      offset = (offset + CS64_ADJUSTMENT1) & MASK
    }
    terms.push(term)
    offsets.push(offset)
  })

  let swapAcc = 0n
  let swapLast = 0n
  let state = 0n
  let acc = 0n
  for (let i = 0; i < terms.length; i += 2) {
    const x = terms[i]
    const y = terms[i + 1]
    let t = rol16((offsets[i] + x) & MASK)
    let q = (t * 0x76f50f34n) & MASK
    swapAcc = (swapAcc + ((rol16(q) * 0xc3efea97n + q) & MASK)) & MASK
    t = rol16((offsets[i + 1] + y) & MASK)
    q = (t * 0x1881ce3cn) & MASK
    swapLast = (rol16(q) * 0x35bd1ec9n + q) & MASK
    swapAcc = (swapAcc + swapLast) & MASK

    state = (state * keyA + x) & MASK
    state = (rol16(state) * 0xcf98b111n) & MASK
    state = (rol16(state) * 0x87085b9fn) & MASK
    state = (rol16(state) * 0x12ceb96dn) & MASK
    state = (rol16(state) * 0x257e1d83n) & MASK
    acc = (acc + state) & MASK
    t = (state * keyB + y) & MASK
    t = (rol16(t) * 0xa27416f5n) & MASK
    t = (rol16(t) * 0xd38396ffn) & MASK
    state = (rol16((rol16(t) * 0x7c932b89n) & MASK) * 0xbfa49f69n) & MASK
    acc = (acc + state) & MASK
  }
  return [swapLast ^ state, swapAcc ^ acc]
}

const hex32 = (value: bigint) => value.toString(16).padStart(8, '0')

/** 生成当前时刻的 Sec-MS-GEC 令牌（5 分钟内稳定，可缓存） */
export function generateSecMsGec(unixSeconds = Date.now() / 1000): string {
  let ticks = unixSeconds + WIN_EPOCH
  ticks -= ticks % 300
  ticks *= S_TO_NS / 100
  const data = Array.from(Buffer.from(`${Math.round(ticks)}${TRUSTED_CLIENT_TOKEN}`, 'ascii'))

  const digest = sha256Digest(data)
  const [c0, c1] = cs64Digest(data, digest)
  // Python 用 struct.pack("<II", ...) 小端写出
  const swap32 = (v: bigint) =>
    ((v & 0xffn) << 24n) | ((v & 0xff00n) << 8n) | ((v >> 8n) & 0xff00n) | ((v >> 24n) & 0xffn)
  const cs64 = [c0, c1]
    .map(v => hex32(swap32(v)))
    .join('')
    .toUpperCase()
  const sha = digest.map(hex32).join('').toUpperCase()
  return `${cs64}-${sha}`
}
