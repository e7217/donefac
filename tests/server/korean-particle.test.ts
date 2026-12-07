import assert from 'node:assert/strict';
import test from 'node:test';
import { withParticle } from '../../shared/korean-particle';

test('withParticle picks the particle form from the final syllable', () => {
  assert.equal(withParticle('스프린트', '을/를'), '스프린트를');
  assert.equal(withParticle('모듈', '을/를'), '모듈을');
  assert.equal(withParticle('릴리스', '이/가'), '릴리스가');
  assert.equal(withParticle('모듈', '이/가'), '모듈이');
  assert.equal(withParticle('스프린트', '은/는'), '스프린트는');
  assert.equal(withParticle('모듈', '과/와'), '모듈과');
  assert.equal(withParticle('스프린트', '과/와'), '스프린트와');
});

test('withParticle treats a final ㄹ as vowel-like for 으로/로', () => {
  assert.equal(withParticle('모듈', '으로/로'), '모듈로');
  assert.equal(withParticle('스프린트', '으로/로'), '스프린트로');
  assert.equal(withParticle('업무 목록', '으로/로'), '업무 목록으로');
});

test('withParticle falls back to the combined form for non-Hangul endings', () => {
  assert.equal(withParticle('Sprint 3', '을/를'), 'Sprint 3을(를)');
});
