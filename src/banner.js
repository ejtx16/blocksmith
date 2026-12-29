import { styleText } from 'node:util';

const BLOCK = ['      ▄████▄', '      ██████'];
const ANVIL = [' ▀██████████████', '    ▀███████▀', '    ▄███████▄'];

/** Violet marks the block. This shade (#a08ae8) shows up on light and dark terminals. */
function accent(text) {
  const exact = process.stdout.isTTY && process.stdout.getColorDepth() >= 24;
  return exact ? `\x1b[38;2;160;138;232m${text}\x1b[39m` : styleText('magenta', text);
}

/** The icon for terminals: a block on an anvil, with the name beside it. */
export function banner(tagline) {
  const [top, bottom] = BLOCK;
  const [face, ...base] = ANVIL;
  return [accent(top), `${accent(bottom.padEnd(20))}blocksmith`, `${face.padEnd(20)}${styleText('dim', tagline)}`, ...base].join('\n');
}
