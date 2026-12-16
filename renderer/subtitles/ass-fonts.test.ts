import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractAssFontNames,
  resolveDetectedFontsToAvailableFonts,
  setRuntimeMediaProxyOrigin,
  getRuntimeAssetUrl,
} from './ass-fonts.ts';
import { isAssSubtitleContent, parseSubtitles, computeHasSubtitlesAvailable } from '../subtitle-utils.ts';

test('extractAssFontNames parses Style lines and inline \\fn override tags', () => {
  const sample = [
    '[Script Info]',
    'Title: Test',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize',
    'Style: Default,Noto Sans JP,48',
    'Style: Sign,Lato Bold,36',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    'Dialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,{\\fnOpen Sans}Hello{\\fnImpact Italic}World',
  ].join('\n');

  const fonts = extractAssFontNames(sample);
  assert.deepEqual(fonts.sort(), ['Impact Italic', 'Lato Bold', 'Noto Sans JP', 'Open Sans']);
  assert.equal(isAssSubtitleContent(sample), true);
  assert.equal(isAssSubtitleContent('1\n00:00:01,000 --> 00:00:02,000\nHello'), false);
});

test('parseSubtitles parses SRT, VTT, and ASS dialogue lines safely', () => {
  const srt = '1\n00:00:01,500 --> 00:00:03,000\n{\\an8}<b>Hello</b>';
  const srtCues = parseSubtitles(srt);
  assert.equal(srtCues.length, 1);
  assert.equal(srtCues[0].start, 1.5);
  assert.equal(srtCues[0].end, 3);
  assert.equal(srtCues[0].text, '<b>Hello</b>');

  const ass = 'Dialogue: 0,0:00:02.50,0:00:05.00,Default,,0,0,0,,{\\pos(10,20)}Line1\\NLine2';
  const assCues = parseSubtitles(ass);
  assert.equal(assCues.length, 1);
  assert.equal(assCues[0].start, 2.5);
  assert.equal(assCues[0].text, 'Line1<br>Line2');
});

test('resolveDetectedFontsToAvailableFonts maps unmapped weights and uses loopback origin', () => {
  setRuntimeMediaProxyOrigin('http://127.0.0.1:18652');
  const resolved = resolveDetectedFontsToAvailableFonts(
    ['Custom Family SemiBold', 'Unknown Font Italic', 'Existing Font'],
    { 'existing font': 'http://custom/existing.ttf' }
  );
  assert.equal(resolved['existing font'], 'http://custom/existing.ttf');
  assert.equal(resolved['custom family semibold'], getRuntimeAssetUrl('fonts/NotoSans-SemiBold.ttf'));
  assert.equal(resolved['unknown font italic'], getRuntimeAssetUrl('fonts/NotoSans-Italic.ttf'));
  setRuntimeMediaProxyOrigin(null);
});

test('computeHasSubtitlesAvailable returns false only when all subtitle sources and modes are reset', () => {
  const cleanState = {
    availableTextTracks: [],
    subtitles: [],
    assMode: false,
    embeddedSubtitleText: '',
    selectedSubtitleId: 'off',
  };
  assert.equal(computeHasSubtitlesAvailable(cleanState), false);
  assert.equal(computeHasSubtitlesAvailable({ ...cleanState, assMode: true }), true);
  assert.equal(computeHasSubtitlesAvailable({ ...cleanState, embeddedSubtitleText: 'hi' }), true);
  assert.equal(computeHasSubtitlesAvailable({ ...cleanState, selectedSubtitleId: 'demux-0' }), true);
  assert.equal(
    computeHasSubtitlesAvailable({ ...cleanState, subtitles: [{ start: 0, end: 1, text: 'a' }] }),
    true
  );
  assert.equal(
    computeHasSubtitlesAvailable({
      ...cleanState,
      availableTextTracks: [{ id: 'demux-0', label: 'English', source: { type: 'demux', trackIndex: 0 } }],
    }),
    true
  );
});
