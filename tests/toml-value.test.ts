import { describe, expect, test } from 'bun:test'
import { parse } from 'smol-toml'
import { encodeTomlValue } from '../src/toml-value.ts'

describe('launch TOML values', () => {
  test.each([
    ['', '""'],
    ['a"b\\c', '"a\\"b\\\\c"'],
    ['\0\t\r\n\x7f\x85\u2028\u2029', '"\\u0000\\u0009\\u000d\\u000a\\u007f\\u0085\\u2028\\u2029"'],
    ['雪😀', '"雪😀"'],
    ['a\ud800b\udc00c', '"a�b�c"'],
  ])('literal encoding of %j', (input, expected) => {
    expect(encodeTomlValue(input)).toBe(expected)
  })

  const controls = Array.from({ length: 32 }, (_, i) => String.fromCharCode(i)).join('')
    + Array.from({ length: 33 }, (_, i) => String.fromCharCode(0x7f + i)).join('')
  test.each([
    '  leading and trailing  ', controls, '\u2028\u2029',
    '\"\nattack = true\n[other]\nx = [1, 2] #',
    '{"key" = "value"}, ]] \\ /tmp/a b\r\n--config=other=true',
    'é e\u0301 雪 😀 \u{10ffff}',
    '\ud800 lone \udc00 paired \ud83d\ude00',
  ])('round trip remains one assigned value: %j', input => {
    const encoded = encodeTomlValue(input)
    expect(encoded).not.toMatch(/[\x00-\x1f\x7f-\x9f\u2028\u2029]/)
    expect(parse(`value = ${encoded}\nafter = true`)).toEqual({ value: Buffer.from(input, 'utf8').toString('utf8'), after: true })
  })

  test.each([true, false])('Boolean %s remains a Boolean', value => {
    expect(encodeTomlValue(value)).toBe(String(value))
    expect(parse(`value = ${encodeTomlValue(value)}`)).toEqual({ value })
  })

  test('inline table encodes keys and values, including empty tables', () => {
    expect(encodeTomlValue({})).toBe('{}')
    expect(encodeTomlValue({ 'x.y': 'a"b', '': '\n' })).toBe('{"x.y" = "a\\"b", "" = "\\u000a"}')
    const input = { 'x"\n[other]\nkey': '}, outside=true #', '\0\ud800': '雪\\\r\n\udc00' }
    const encoded = encodeTomlValue(input)
    expect(encoded).not.toMatch(/[\x00-\x1f\x7f-\x9f\u2028\u2029]/)
    expect(parse(`value = ${encoded}\nafter = false`)).toEqual({
      value: { 'x"\n[other]\nkey': '}, outside=true #', '\0�': '雪\\\r\n�' }, after: false,
    })
  })
})
