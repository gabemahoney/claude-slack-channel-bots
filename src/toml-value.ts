/** The deliberately small TOML value vocabulary used by launch arguments. */
export type TomlValue = string | boolean | Readonly<Record<string, string>>

function quotedString(value: string): string {
  let encoded = '"'
  for (const char of value) {
    const code = char.codePointAt(0)!
    if (char === '"' || char === '\\') encoded += `\\${char}`
    else if (code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029) {
      encoded += `\\u${code.toString(16).padStart(4, '0')}`
    } else if (code >= 0xd800 && code <= 0xdfff) encoded += '\uFFFD'
    else encoded += char
  }
  return `${encoded}"`
}

/** Fixed code owns key paths; configured data can only become a quoted value. */
export function encodeTomlValue(value: TomlValue): string {
  if (typeof value === 'string') return quotedString(value)
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('Unsupported launch TOML value')
  }
  const prototype = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) throw new TypeError('Unsupported launch TOML table')
  return `{${Object.entries(value).map(([key, entry]) => {
    if (typeof entry !== 'string') throw new TypeError('Unsupported launch TOML table value')
    return `${quotedString(key)} = ${quotedString(entry)}`
  }).join(', ')}}`
}
