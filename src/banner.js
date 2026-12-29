import { styleText } from 'node:util';

const LOGO = [' ▄████████▄', ' ██  ██  ██', ' ▀████████▀'];

/** Violet marks the logo. This shade (#a08ae8) shows up on light and dark terminals. */
function accent(text) {
  const exact = process.stdout.isTTY && process.stdout.getColorDepth() >= 24;
  return exact ? `\x1b[38;2;160;138;232m${text}\x1b[39m` : styleText('magenta', text);
}

/** The logo for terminals: a block with two eyes, with the name beside it. */
export function banner(tagline) {
  const [top, eyes, bottom] = LOGO;
  return [accent(top), `${accent(eyes)}   blocksmith`, `${accent(bottom)}   ${styleText('dim', tagline)}`].join('\n');
}
