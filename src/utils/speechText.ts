/**
 * 播报文本清洗：把「给观众看的回复」变成「念给观众听的话」。
 *
 * 评论区文本里天然带很多只适合看、不适合念的东西：
 *   {用户名} 占位符、[微笑] 表情码、链接、emoji、markdown 符号、重复标点……
 * 直接塞给 TTS 会念出「左大括号用户名右大括号」「方括号微笑」，非常出戏。
 *
 * 这里只做「念出来像人话」的清洗，不改配置文件、不写回任何状态。
 */

export interface PronunciationRule {
  from: string
  to: string
}

/**
 * 常见 emoji / 图形符号：直接删掉，不要留空格造成断句。
 *
 * 变体选择符（FE0F）和零宽连接符（200D）单独写成分支：它们是组合符，
 * 跟基字符塞进同一个字符类会被 lint 判为「可能只吃掉半个字形」。
 */
const EMOJI_PATTERN =
  /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{2190}-\u{21FF}\u{2B00}-\u{2BFF}]|\u{FE0F}|\u{200D}/gu

/**
 * 清洗成适合朗读的文本。
 * @param text 原始回复文本
 * @param username 该条回复的目标观众昵称（用于替换 {用户名}）
 * @param rules 用户自定义的读音替换，按配置顺序逐条替换
 */
export function cleanForSpeech(
  text: string,
  username?: string,
  rules: PronunciationRule[] = [],
): string {
  let result = text

  // 1. {用户名} 占位符：替换成真实昵称，没有就念「这位朋友」
  result = result.replace(/\{用户名\}/g, username?.trim() || '这位朋友')

  // 2. 平台表情码 [微笑] / [玫瑰]：删掉。里面可能是数字如 [22]
  result = result.replace(/\[[^\]]{1,8}\]/g, '')

  // 3. 链接：念出来没有意义
  result = result.replace(/https?:\/\/\S+/gi, '')

  // 4. emoji 和图形符号
  result = result.replace(EMOJI_PATTERN, '')

  // 5. markdown / 代码符号
  result = result.replace(/[`*_#>]/g, '')

  // 6. 用户自定义读音替换（商品名、品牌名、数字口径等）
  for (const rule of rules) {
    if (!rule.from) continue
    // 支持正则里的特殊字符：按字面量替换，不做正则解析
    result = result.split(rule.from).join(rule.to)
  }

  // 7. 收尾：压掉多余空白与重复标点，避免 TTS 读出奇怪停顿
  result = result
    .replace(/[ \t]+/g, ' ')
    .replace(/[，,]{2,}/g, '，')
    .replace(/[。.]{2,}/g, '。')
    .replace(/[！!]{2,}/g, '！')
    .replace(/[？?]{2,}/g, '？')
    .trim()

  return result
}

/**
 * 从填写规则文本里提取可能的商品名/主播名（「」书名号内的词）。
 * 用户可据此一键建立读音词典，不用手动抄。
 */
export function extractNamesFromRules(notes: Record<string, string[]>): string[] {
  const names = new Set<string>()
  for (const list of Object.values(notes)) {
    for (const note of list) {
      // 只取「XX」形式，且长度合理（1~30 字），排除纯数字
      for (const match of note.matchAll(/「([^」]{1,30})」/g)) {
        const name = match[1].trim()
        if (name && !/^\d+$/.test(name)) names.add(name)
      }
    }
  }
  return [...names]
}
