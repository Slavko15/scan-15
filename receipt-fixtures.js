export const RECEIPT_FIXTURES = {
  'IMG_7385.jpeg': {
    src: 'tests/IMG_7385.jpeg',
    normalizedQuad: [
      { x: 0.324887, y: 0.106625 },
      { x: 0.805075, y: 0.119 },
      { x: 0.802613, y: 0.91925 },
      { x: 0.332275, y: 0.915125 },
    ],
  },
  'IMG_7386.jpeg': {
    src: 'tests/IMG_7386.jpeg',
    normalizedQuad: [
      { x: 0.15462, y: 0.091733 },
      { x: 0.862636, y: 0.105479 },
      { x: 0.855299, y: 0.980652 },
      { x: 0.165625, y: 0.985234 },
    ],
  },
};

export function buildFixtureQuad(name, width, height) {
  const fixture = RECEIPT_FIXTURES[name];
  if (!fixture) {
    throw new Error(`Unknown fixture "${name}"`);
  }
  return fixture.normalizedQuad.map((point) => ({
    x: point.x * width,
    y: point.y * height,
  }));
}
