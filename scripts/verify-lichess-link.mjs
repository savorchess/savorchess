import assert from 'node:assert/strict';
import { lichessPgnUrl, parseLichessStudyLink } from '../src/domain/lichess-link.ts';

const ok = {
  'https://lichess.org/study/LF4x850G': { studyId: 'LF4x850G' },
  ' https://lichess.org/study/LF4x850G/ ': { studyId: 'LF4x850G' },
  'lichess.org/study/LF4x850G?x=1#c': { studyId: 'LF4x850G' },
  'http://www.lichess.org/study/LF4x850G/AbCd1234': { studyId: 'LF4x850G', chapterId: 'AbCd1234' },
  'https://lichess.org/study/LF4x850G/AbCd1234/extra': { studyId: 'LF4x850G', chapterId: 'AbCd1234' },
};
for (const [input, expected] of Object.entries(ok)) assert.deepEqual(parseLichessStudyLink(input), expected, input);

for (const input of [
  '', 'LF4x850G', 'https://lichess.org/study/short', 'https://lichess.org/study/LF4x850GX',
  'https://lichess.org/@/user', 'https://evil.example/lichess.org/study/LF4x850G',
  'https://lichess.org.evil.example/study/LF4x850G', 'https://lichess.org/study/LF4x850G@evil.example',
  'javascript:alert(1)', 'https://lichess.org/study/LF4x850G\evil', 'https://lichess.org/practice/LF4x850G',
]) assert.equal(parseLichessStudyLink(input), null, input);

assert.equal(lichessPgnUrl({ studyId: 'LF4x850G' }), 'https://lichess.org/api/study/LF4x850G.pgn');
assert.equal(lichessPgnUrl({ studyId: 'LF4x850G', chapterId: 'AbCd1234' }), 'https://lichess.org/api/study/LF4x850G/AbCd1234.pgn');
console.log('OK: Lichess study links.');
