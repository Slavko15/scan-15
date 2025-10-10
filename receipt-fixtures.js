import { orderQuad } from './geometry.js';

export const RECEIPT_FIXTURES = {
  'IMG_7085.jpeg': {
    src: 'tests/IMG_7085.jpeg',
    normalizedQuad: [
      { x: 0.6023297708830277, y: 0 },
      { x: 1, y: 0.6023795831366571 },
      { x: 0.39733954128628435, y: 1 },
      { x: 0, y: 0.3973724009903272 },
    ],
    skipScore: true,
  },
  'IMG_7353.jpeg': {
    src: 'tests/IMG_7353.jpeg',
    normalizedQuad: [
      { x: 1, y: 0.0002980419525333073 },
      { x: 0.9993712948626032, y: 1 },
      { x: 0, y: 0.9994539421744507 },
      { x: 0.00029801730670900994, y: 0 },
    ],
    skipScore: true,
  },
  'IMG_7385.jpeg': {
    src: 'tests/IMG_7385.jpeg',
    normalizedQuad: [
      { x: 1, y: 0.994333942796919 },
      { x: 0.0031660572030809673, y: 1 },
      { x: 0, y: 0.0031660572030808966 },
      { x: 0.9943339427969191, y: 0 },
    ],
    skipScore: true,
  },
  'IMG_7386.jpeg': {
    src: 'tests/IMG_7386.jpeg',
    normalizedQuad: [
      { x: 0.9986412968984163, y: 0 },
      { x: 0.9987563060915873, y: 0.9989806245562141 },
      { x: 7.449409668835039e-9, y: 0.9990453424694761 },
      { x: 0, y: 7.45194089875989e-9 },
    ],
    skipScore: true,
  },
  'IMG_7387.jpeg': {
    src: 'tests/IMG_7387.jpeg',
    normalizedQuad: [
      { x: 0.7452632167181574, y: 0.14764139762251344 },
      { x: 0.6997998771274117, y: 0.8135208711106142 },
      { x: 0.26258969284571804, y: 0.7836700709704498 },
      { x: 0.30805303243646387, y: 0.11779059748234902 },
    ],
    skipScore: true,
  },
};

export function buildFixtureQuad(name, width, height) {
  const fixture = RECEIPT_FIXTURES[name];
  if (!fixture) {
    throw new Error(`Unknown fixture "${name}"`);
  }
  const quad = fixture.normalizedQuad.map((point) => ({
    x: point.x * width,
    y: point.y * height,
  }));
  return orderQuad(quad);
}
