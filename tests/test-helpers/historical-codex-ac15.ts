/** Frozen accf911f recipe for the retained 0.179.0 native captures.
 * Current AC15 uses the independently approved shorter body and small cap. */
export function historicalCodexAC15Body() {
  let state = 20261017
  const words = 'amber birch cedar dawn elm fern grove harbor iris jade kelp lake maple nest oak pine quartz reed shore thyme umber vale willow yarrow zephyr acorn brook coral dune ember field garden hazel island juniper kite linen meadow nutmeg olive pebble robin sage tulip violet walnut azure blossom clover drift feather ginger honey ivory jasmine lilac moss orchard petal ripple sorrel'.split(' ')
  const separators = [' ', ' ', ' ', ', ', '. ', '; ', ': ', ' - ', '! ', '? ']
  const pick = (values: string[]) => { state = (Math.imul(1664525, state) + 1013904223) >>> 0; return values[(state >>> 16) % values.length]! }
  let body = ''
  for (const width of [1700, 1700, 1600]) {
    let span = ''
    while (span.length < width) {
      let token = pick(words) + pick(separators)
      const remaining = width - span.length
      if (token.length > remaining || remaining - token.length === 1) token = remaining % 2 === 0 ? 'a ' : 'ox '
      span += token
    }
    body += span
  }
  if (Buffer.byteLength(body) !== 5000) throw new Error('historical body recipe drift')
  return body
}
