// review status:unreviewed

import process from 'node:process';
import { styleText } from 'node:util';

type ColorStyle =
  | 'bgCyan'
  | 'bgRed'
  | 'black'
  | 'blue'
  | 'bold'
  | 'cyan'
  | 'dim'
  | 'gray'
  | 'green'
  | 'greenBright'
  | 'magenta'
  | 'red'
  | 'underline'
  | 'white'
  | 'yellow'
  | 'yellowBright';

function colorsEnabled(): boolean {
  if ('NO_COLOR' in process.env) return false;
  const force = process.env.FORCE_COLOR;
  if (force !== undefined) return force !== '0' && force !== 'false';
  return !!process.stdout.isTTY;
}

function applyStyle(style: ColorStyle, text: string): string {
  if (!colorsEnabled()) return text;
  return styleText(style, text, { validateStream: false });
}

const pc = {
  bgCyan: (text: string) => applyStyle('bgCyan', text),
  bgRed: (text: string) => applyStyle('bgRed', text),
  black: (text: string) => applyStyle('black', text),
  blue: (text: string) => applyStyle('blue', text),
  bold: (text: string) => applyStyle('bold', text),
  cyan: (text: string) => applyStyle('cyan', text),
  dim: (text: string) => applyStyle('dim', text),
  gray: (text: string) => applyStyle('gray', text),
  green: (text: string) => applyStyle('green', text),
  greenBright: (text: string) => applyStyle('greenBright', text),
  magenta: (text: string) => applyStyle('magenta', text),
  red: (text: string) => applyStyle('red', text),
  underline: (text: string) => applyStyle('underline', text),
  white: (text: string) => applyStyle('white', text),
  yellow: (text: string) => applyStyle('yellow', text),
  yellowBright: (text: string) => applyStyle('yellowBright', text),
};

export default pc;
