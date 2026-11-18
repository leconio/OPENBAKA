import test from 'node:test';
import assert from 'node:assert/strict';
import {
  correctScreenshotGeometry,
  correctScreenSize,
} from '../../packages/host/src/android-screenshot-geometry.mjs';

const caption = (a, b, c, d) =>
  `Screenshot is ${a}x${b}. Screen coordinates are ${c}x${d}. To tap something you see in this screenshot, multiply its x by 1 and y by 1.`;
test('a real UU landscape capture uses rotated Android tap dimensions without altering the image', () => {
  const image = { type: 'image', mimeType: 'image/png', data: 'unchanged-original-image' };
  const input = { content: [{ type: 'text', text: caption(1024, 461, 1080, 2400) }, image] };
  const result = correctScreenshotGeometry(input);
  assert.match(result.content[0].text, /Screen coordinates are 2400x1080/);
  assert.match(result.content[0].text, /x by 2\.344 and y by 2\.343/);
  assert.equal(result.content[1], image);
  assert.match(input.content[0].text, /1080x2400/);
});
test('portrait captures from a landscape physical size and full-size images also map correctly', () => {
  assert.match(
    correctScreenshotGeometry({ content: [{ type: 'text', text: caption(461, 1024, 2400, 1080) }] })
      .content[0].text,
    /1080x2400/,
  );
  assert.match(
    correctScreenshotGeometry({ content: [{ type: 'text', text: caption(2400, 1080, 1080, 2400) }] })
      .content[0].text,
    /coordinates match/,
  );
});
test('matching orientation, unknown dimensions and unrelated text are preserved', () => {
  for (const text of [
    caption(473, 1024, 1080, 2340),
    caption(100, 100, 1080, 2400),
    caption(0, 461, 1080, 2400),
    'Unrelated observation',
  ]) {
    const result = { content: [{ type: 'text', text }] };
    assert.equal(correctScreenshotGeometry(result), result);
  }
});

test('screen-size queries agree with current orientation and do not advertise unknown physical dimensions as tap coordinates', () => {
  const size = { content: [{ type: 'text', text: 'Screen size is 1080x2400 pixels' }] };
  const orientation = { content: [{ type: 'text', text: 'Current device orientation is landscape' }] };
  assert.match(correctScreenSize(size, orientation).content[0].text, /2400x1080/);
  assert.match(
    correctScreenSize(size, null).content[0].text,
    /Physical screen size.*orientation is unavailable/,
  );
  assert.match(size.content[0].text, /1080x2400/);
});
