import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildForwardTwiML,
  buildIncomingCallTwiML,
  buildInvalidChoiceTwiML,
  buildRecordTwiML
} from '../server.js';

const config = {
  forwardToNumber: '+15551234567',
  callerId: '+15557654321',
  sayVoice: 'alice',
  sayLanguage: 'en-US'
};

test('incoming call TwiML gathers one digit and says the requested prompt', () => {
  const xml = buildIncomingCallTwiML('https://example.com/voice/menu', config);

  assert.match(xml, /<Gather input="dtmf" numDigits="1" action="https:\/\/example.com\/voice\/menu" method="POST" timeout="8">/);
  assert.match(xml, /Press 1 to be connected or press 2 to leave a voicemail\./);
});

test('pressing 1 TwiML dials the configured forwarding number', () => {
  const xml = buildForwardTwiML(config);

  assert.match(xml, /<Dial answerOnBridge="true" timeout="30" callerId="\+15557654321">/);
  assert.match(xml, /<Number>\+15551234567<\/Number>/);
});

test('pressing 2 TwiML records voicemail and sends a status callback', () => {
  const xml = buildRecordTwiML(
    'https://example.com/voice/voicemail-complete',
    'https://example.com/voice/recording-status',
    config
  );

  assert.match(xml, /<Record action="https:\/\/example.com\/voice\/voicemail-complete" method="POST"/);
  assert.match(xml, /recordingStatusCallback="https:\/\/example.com\/voice\/recording-status"/);
  assert.match(xml, /finishOnKey="#"/);
});

test('invalid digit redirects caller back to the menu', () => {
  const xml = buildInvalidChoiceTwiML('https://example.com/voice', config);

  assert.match(xml, /That was not a valid choice/);
  assert.match(xml, /<Redirect method="POST">https:\/\/example.com\/voice<\/Redirect>/);
});
