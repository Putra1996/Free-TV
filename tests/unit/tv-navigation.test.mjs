import test from 'node:test';
import assert from 'node:assert/strict';
import { findSpatialTarget, isRemoteBack, remoteKey } from '../../src/lib/tv-navigation.js';

const rect = (left, top, width, height) => ({ left, top, right: left + width, bottom: top + height });

test('remote direction chooses a nearby item in the same row or column', () => {
  const origin = rect(100, 100, 40, 40);
  const options = [
    { element: 'far-right', rect: rect(250, 100, 40, 40) },
    { element: 'diagonal', rect: rect(155, 220, 40, 40) },
    { element: 'right', rect: rect(155, 100, 40, 40) },
    { element: 'down', rect: rect(100, 160, 40, 40) },
  ];
  assert.equal(findSpatialTarget(origin, options, 'ArrowRight'), 'right');
  assert.equal(findSpatialTarget(origin, options, 'ArrowDown'), 'down');
  assert.equal(findSpatialTarget(origin, options, 'ArrowLeft'), null);
});

test('legacy TV webviews can provide only numeric navigation and channel keys', () => {
  assert.equal(remoteKey({ key: 'Unidentified', keyCode: 39 }), 'ArrowRight');
  assert.equal(remoteKey({ key: '', keyCode: 13 }), 'Enter');
  assert.equal(remoteKey({ key: 'Unidentified', keyCode: 50 }), '2');
  assert.equal(remoteKey({ key: 'Unidentified', keyCode: 99 }), '3');
  assert.equal(remoteKey({ key: 'ArrowUp', keyCode: 38 }), 'ArrowUp');
});

test('common browser, Android, Tizen and webOS back keys are recognized', () => {
  for (const event of [{ key: 'Escape' }, { key: 'BrowserBack' }, { key: 'Backspace' }, { key: 'Unidentified', keyCode: 4 }, { key: 'Unidentified', keyCode: 10009 }, { key: 'Unidentified', keyCode: 461 }]) {
    assert.equal(isRemoteBack(event), true);
  }
  assert.equal(isRemoteBack({ key: 'Enter' }), false);
});
