'use strict';

/**
 * A phrase matrix for the instant commands (no AI): per family, realistic English and Hinglish phrasings that MUST
 * match with this exact result, and near misses that must NOT match (they go to the AI).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseQuick } = require('../src/main/quick');

const open = (target) => ({ kind: 'open', target });
const quit = (target) => ({ kind: 'quit', target });
const google = (query) => ({ kind: 'search', where: 'google', query });
const yt = (query, play = true, browser = null) => ({ kind: 'search', where: 'youtube', query, play, ...(browser ? { browser } : {}) });
const sp = (query, play = true) => ({ kind: 'search', where: 'spotify', query, play });
const vol = (change, level) => (level === undefined ? { kind: 'volume', change } : { kind: 'volume', change, level });
const media = (change) => ({ kind: 'media', change });
const keys = (combo, browser = false) => (browser ? { kind: 'ui', act: 'keys', combo, browser: true } : { kind: 'ui', act: 'keys', combo });
const scroll = (dir, amount) => ({ kind: 'ui', act: 'scroll', dir, amount });
const press = (combo, extra = {}) => ({ kind: 'ui', act: 'keys', combo, pressed: true, ...extra });
const type = (text) => ({ kind: 'ui', act: 'type', text });
const click = (button = 'left', count = 1) => ({ kind: 'ui', act: 'click', button, count });
const again = (half = false) => ({ kind: 'again', half });
const find = (query) => ({ kind: 'ui', act: 'find', query, browser: true });

const FAMILIES = {
  'open app': {
    yes: [
      ['open safari', open('safari')],
      ['Open Notes.', open('notes')],
      ['launch calendar', open('calendar')],
      ['please open system settings', open('system settings')],
      ['safari kholo', open('safari')],
      ['notes khol do', open('notes')],
      ['chrome open karo', open('chrome')],
      ['open the calculator app', open('calculator')],
      ['open chrome browser', open('chrome')],
      ['open google chrome browser', open('google chrome')],
      ['chrome browser kholo', open('chrome')],
      ['open whatsapp application', open('whatsapp')],
      ['open the safari web browser', open('safari')],
    ],
    no: [
      'open',
      'open this',
      'open it',
      'open everything',
      'open notes and write a shopping list',
      'is safari open',
      'open the file I downloaded yesterday from the email and rename it',
    ],
  },
  'open site': {
    yes: [
      ['open youtube', open('youtube')],
      ['go to github.com', open('github.com')],
      ['open irctc dot co dot in', open('irctc dot co dot in')],
      ['instagram kholo', open('instagram')],
      ['take me to gmail', open('gmail')],
      ['open insta', open('insta')],
    ],
    no: [
      'open youtube, then email Sam',
      'show me the weather and the news',
      'go to the shop and buy milk',
      'open whatsapp and message Rahul',
    ],
  },
  search: {
    yes: [
      ['google weather in delhi', google('weather in delhi')],
      ['search for pizza near me', google('pizza near me')],
      ['look up python tutorials', google('python tutorials')],
      ['search how to tie a tie on google', google('how to tie a tie')],
      ['weather dhundo', google('weather')],
      ['iphone price google karo', google('iphone price')],
      ['google pe cricket score search karo', google('cricket score')],
    ],
    no: [
      'search',
      'search karo',
      'search my files for invoice',
      'whatsapp pe rahul ko search karo',
      'notes me meeting dhundo',
      'google',
    ],
  },
  'youtube and spotify play': {
    yes: [
      ['play lofi music on youtube', yt('lofi music')],
      ['search youtube for lofi music', yt('lofi music', false)],
      ['open youtube and play lofi music', yt('lofi music')],
      ['youtube pe lofi music chalao', yt('lofi music')],
      ['youtube kholo aur lofi music chalao', yt('lofi music')],
      ['lofi music youtube pe lagao', yt('lofi music')],
      ['play kesariya on spotify', sp('kesariya')],
      ['open spotify and play kesariya', sp('kesariya')],
      ['spotify pe kesariya lagao', sp('kesariya')],
      ['spotify pe kesariya sunao', sp('kesariya')],
      ['search kesariya on spotify', sp('kesariya', false)],
      // new: no site named plays on YouTube
      ['play arijit singh album', yt('arijit singh album')],
      ['play kesariya', yt('kesariya')],
      ['play arijit singh songs', yt('arijit singh songs')],
      ['play the weeknd', yt('the weeknd')],
      ['play arijit singh songs on youtube', yt('arijit singh songs')],
      ['kesariya chalao', { kind: 'open', target: 'kesariya', orPlay: true }],
      ['arijit singh ke gaane chalao', yt('arijit singh')],
      ['arijit singh ka album chalao', yt('arijit singh album')],
      ['arijit singh ka gaana bajao', yt('arijit singh')],
      ['arijit singh ke songs sunao', yt('arijit singh songs')],
      ['arijit singh ki songs lagao', yt('arijit singh songs')],
      ['mujhe arijit singh ke gaane sunao', yt('arijit singh')],
      ['arijit singh ke gaane play karo', yt('arijit singh')],
      ['youtube pe arijit singh ke gaane chalao', yt('arijit singh')],
      ['spotify pe arijit singh ka album lagao', sp('arijit singh album')],
      ['play arijit singh album on spotify', sp('arijit singh album')],
      ['play arijit singh songs spotify pe', sp('arijit singh songs')],
      ['arijit singh ke gaane spotify pe chalao', sp('arijit singh')],
      // new: in a named browser
      ['open chrome and play arijit singh album', yt('arijit singh album', true, 'Google Chrome')],
      ['Open Chrome and play Arijit Singh album.', yt('arijit singh album', true, 'Google Chrome')],
      ['chrome kholo aur arijit singh ka album chalao', yt('arijit singh album', true, 'Google Chrome')],
      ['safari mein arijit singh ke gaane chalao', yt('arijit singh', true, 'Safari')],
      ['open safari and play lofi beats', yt('lofi beats', true, 'Safari')],
      ['launch firefox then play lofi beats', yt('lofi beats', true, 'Firefox')],
      ['open brave and play lofi beats', yt('lofi beats', true, 'Brave Browser')],
      ['open edge and play lofi beats', yt('lofi beats', true, 'Microsoft Edge')],
      ['open arc and play lofi beats on youtube', yt('lofi beats', true, 'Arc')],
      ['play lofi beats in chrome', yt('lofi beats', true, 'Google Chrome')],
      ['play lofi beats on youtube in safari', yt('lofi beats', true, 'Safari')],
      ['lofi beats chrome me chalao', yt('lofi beats', true, 'Google Chrome')],
      ['chrome kholo aur youtube pe lofi beats chalao', yt('lofi beats', true, 'Google Chrome')],
    ],
    no: [
      'play this on youtube',
      'play this song on spotify',
      'open youtube and play this',
      'youtube kholo aur ye chalao',
      'play a song',
      'play the video I sent',
      'play next episode on netflix',
      'play the next episode',
      'play kesariya on netflix',
      'play stranger things on netflix',
      'kesariya netflix pe chalao',
      'play arijit singh album and send it to mom',
      'play arijit singh songs then share it',
      'play arijit singh songs and then send it to Rahul on whatsapp',
      'arijit singh ke gaane chalao aur mom ko bhej do',
      'mom ko gaana bhejo aur arijit singh ke gaane chalao',
      'open chrome and play this',
      'open chrome and play the video I sent',
      'open chrome and play kesariya on spotify',
      'play arijit singh album and open spotify',
      'play something',
      'play it',
      'play it on youtube',
    ],
  },
  'not music (Hinglish verbs and "play" words that are something else)': {
    yes: [
      ['play store kholo', open('play store')],
      ['play store', open('play store')],
      ['play store chalao', open('play store')],
      ['spotify pe kesariya lagao', sp('kesariya')],
      ['kesariya chalao', { kind: 'open', target: 'kesariya', orPlay: true }],
      ['arijit singh ke gaane lagao', yt('arijit singh')],
      ['arijit singh ke gaane sunao', yt('arijit singh')],
      ['arijit singh ka album bajao', yt('arijit singh album')],
      // bare "X chalao" that is not a song: an open of that name (an app if there is one, else the AI), never a YouTube play
      ['gaadi chalao', open('gaadi')],
      ['fan chalao', open('fan')],
      ['light chalao', open('light')],
      ['tv chalao', open('tv')],
      ['wifi chalao', open('wifi')],
      ['bluetooth chalao', open('bluetooth')],
      ['hotspot chalao', open('hotspot')],
      ['kaam chalao', open('kaam')],
      ['dimag chalao', open('dimag')],
      ['tests chalao', open('tests')],
      ['npm test chalao', open('npm test')],
      ['build chalao', open('build')],
      ['server chalao', open('server')],
      ['meeting chalao', open('meeting')],
      ['presentation chalao', open('presentation')],
      ['timer chalao', open('timer')],
      ['alarm chalao', open('alarm')],
    ],
    no: [
      // calls
      'mummy ko phone lagao', 'papa ko call lagao', 'rahul ko video call lagao', 'phone lagao', 'video call lagao',
      // alarms and settings
      'alarm lagao', 'timer lagao', '5 minute ka timer lagao', 'reminder lagao', 'dnd lagao', 'focus mode lagao',
      'screen lock lagao', 'password lagao', 'wallpaper lagao',
      // spoken asks
      'joke sunao', 'ek joke sunao', 'news sunao', 'notifications sunao', 'mausam sunao', 'weather sunao', 'calendar sunao',
      'kal ka plan sunao', 'apna naam sunao',
      // idioms
      'pata lagao', 'hisaab lagao', 'andaza lagao', 'dimaag lagao', 'paise lagao', 'kitna time lagao',
      // English play
      'play pause', 'play again', 'play back', 'play chess', 'play with me', 'play cricket score', 'play news',
      'AC kaise chalao', 'kya chalao',
    ],
  },
  volume: {
    yes: [
      ['volume up', vol('up')],
      ['turn the volume down', vol('down')],
      ['awaaz badhao', vol('up')],
      ['volume kam karo', vol('down')],
      ['mute', vol('mute')],
      ['unmute', vol('unmute')],
      ['set volume to 40', vol('set', 40)],
      ['volume 30 percent', vol('set', 30)],
    ],
    no: [
      'volume',
      'turn it up',
      'set volume to loud',
      'increase the brightness',
      'volume up and play music',
      'mute the call and tell Rahul',
    ],
  },
  'media keys': {
    yes: [
      ['pause', media('pause')],
      ['pause the music', media('pause')],
      ['gaana band karo', media('pause')],
      ['resume', media('play')],
      ['play', media('play')],
      ['play music', media('play')],
      ['gaana lagao', media('play')],
      ['music bajao', media('play')],
      ['gaane chalao', media('play')],
      ['gaana chalao', media('play')],
      ['music chalao', media('play')],
      ['next song', media('next')],
      ['skip', media('next')],
      ['agla gaana', media('next')],
      ['previous song', media('previous')],
      ['pichla gaana', media('previous')],
    ],
    no: [
      'pause the download',
      'skip the intro and summarise',
      'next week meeting',
      'stop',
      'previous page',
    ],
  },
  'quit app': {
    yes: [
      ['quit safari', quit('safari')],
      ['close notes', quit('notes')],
      ['exit slack', quit('slack')],
      ['safari band karo', quit('safari')],
      ['notes close karo', quit('notes')],
      ['spotify quit karo', quit('spotify')],
    ],
    no: [
      'quit',
      'close this',
      'close the window',
      'close this tab',
      'close everything',
      'close all tabs and windows',
      'exit the room and lock the door',
    ],
  },
  scroll: {
    yes: [
      ['scroll down', scroll('down', 2)],
      ['scroll up a bit', scroll('up', 1)],
      ['neeche scroll karo', scroll('down', 2)],
      ['thoda upar jao', scroll('up', 1)],
      ['scroll down 3 times', scroll('down', 3)],
      ['scroll down a lot', scroll('down', 5)],
    ],
    no: [
      'scroll',
      'scroll to the bottom of the page',
      'scroll down and click the first link',
      'down',
      'go down the list and tell me the prices',
    ],
  },
  tabs: {
    yes: [
      ['next tab', keys('ctrl+tab')],
      ['previous tab', keys('ctrl+shift+tab')],
      ['go to the next tab', keys('ctrl+tab')],
      ['agla tab', keys('ctrl+tab')],
      ['pichla tab', keys('ctrl+shift+tab')],
      ['new tab', keys('cmd+t', true)],
      ['naya tab kholo', keys('cmd+t', true)],
    ],
    no: [
      'tab',
      'next tab and reload',
      'switch to tab 3',
      'close tab',
      'new window',
    ],
  },
  zoom: {
    yes: [
      ['zoom in', keys('cmd+=')],
      ['zoom out', keys('cmd+-')],
      ['zoom in karo', keys('cmd+=')],
      ['zoom badhao', keys('cmd+=')],
      ['zoom out karo', keys('cmd+-')],
    ],
    no: [
      'zoom',
      'zoom call with mom',
      'zoom in on the photo and crop it',
      'zoom in on the map',
    ],
  },
  'back forward reload': {
    yes: [
      ['go back', keys('cmd+[', true)],
      ['go forward', keys('cmd+]', true)],
      ['reload', keys('cmd+r', true)],
      ['refresh the page', keys('cmd+r', true)],
      ['peeche jao', keys('cmd+[', true)],
      ['aage jao', keys('cmd+]', true)],
    ],
    no: [
      'go back to the office',
      'back up my files',
      'refresh my memory',
      'forward this to mom',
      'reload the gun',
    ],
  },
  undo: {
    yes: [
      ['undo', keys('cmd+z')],
      ['undo that', keys('cmd+z')],
      ['undo it', keys('cmd+z')],
      ['undo karo', keys('cmd+z')],
    ],
    no: [
      'undo the last three commits',
      'undone',
      'undo and redo',
      'can you undo my changes in the doc and save it',
    ],
  },
  press: {
    yes: [
      ['press cmd t', press('cmd+t')],
      ['press enter', press('enter')],
      ['hit escape', press('escape')],
      ['cmd t dabao', press('cmd+t')],
      ['press shift cmd 4', press('shift+cmd+4')],
      ['press command+shift+q', press('cmd+shift+q', { refused: true })],
    ],
    no: [
      'press the red button',
      'press play',
      'press and hold the power button',
      'press',
      'press cmd',
    ],
  },
  type: {
    yes: [
      ['type hello world', type('hello world')],
      ['type "see you at 5"', type('see you at 5')],
      ['hello world type karo', type('hello world')],
      ['type Thanks!', type('Thanks!')],
    ],
    no: [
      'type a reply to Rahul',
      'type my email',
      'type something nice',
      'type out the meeting notes',
      'type',
    ],
  },
  click: {
    yes: [
      ['click', click()],
      ['click here', click()],
      ['double click', click('left', 2)],
      ['right click', click('right', 1)],
      ['click karo', click()],
    ],
    no: [
      'click the blue button',
      'click on login',
      'click and drag it to the trash',
      'double right click',
      'click send and then close',
    ],
  },
  again: {
    yes: [
      ['again', again()],
      ['do it again', again()],
      ['once more', again()],
      ['phir se', again()],
      ['dobara', again()],
      ['thoda aur', again(true)],
      ['a little more', again(true)],
    ],
    no: [
      'again and again',
      'one more thing',
      'again please explain',
      'repeat after me',
      'a little more cheese',
    ],
  },
  find: {
    yes: [
      ['find invoice on this page', find('invoice')],
      ['search for pricing on the page', find('pricing')],
      ['page par pricing dhundo', find('pricing')],
      ['find "refund policy"', find('refund policy')],
    ],
    no: [
      'find',
      'find invoice',
      'find me a flight',
      'find my keys on this page',
      'find the file on the page and open it',
    ],
  },
};

for (const [family, { yes, no }] of Object.entries(FAMILIES)) {
  test(`phrases: ${family} matches`, () => {
    for (const [phrase, expected] of yes) {
      assert.deepStrictEqual(parseQuick(phrase), expected, phrase);
    }
  });
  test(`phrases: ${family} near misses go to the AI`, () => {
    for (const phrase of no) {
      assert.strictEqual(parseQuick(phrase), null, phrase);
    }
  });
}

test('phrases: play keeps song titles that hold small words, and drops Hinglish fillers', () => {
  assert.deepStrictEqual(parseQuick('play stand by me'), yt('stand by me'));
  assert.deepStrictEqual(parseQuick('play call me maybe'), yt('call me maybe'));
  assert.deepStrictEqual(parseQuick('play tom and jerry theme'), yt('tom and jerry theme'));
  assert.deepStrictEqual(parseQuick('play arijit singh album karo'), yt('arijit singh album'));
  assert.deepStrictEqual(parseQuick('hey buddy play kesariya', ['Buddy']), yt('kesariya'));
  assert.deepStrictEqual(parseQuick('arijit singh ka naya gaana chalao'), yt('arijit singh new'));
  assert.strictEqual(parseQuick('pehla gaana sunao'), null);
  assert.strictEqual(parseQuick('kesariya me chalao'), null);
  assert.strictEqual(parseQuick('play lofi and open spotify'), null);
  assert.strictEqual(parseQuick('play hold on tight'), null);
});

test('phrases: "X chalao" for an app or a site still opens it', () => {
  assert.deepStrictEqual(parseQuick('instagram chalao'), open('instagram'));
  assert.deepStrictEqual(parseQuick('spotify chalao'), open('spotify'));
  assert.deepStrictEqual(parseQuick('chrome chalao'), open('chrome'));
  assert.deepStrictEqual(parseQuick('google chrome chalao'), open('google chrome'));
  assert.deepStrictEqual(parseQuick('notes chalao'), { kind: 'open', target: 'notes', orPlay: true });
});
