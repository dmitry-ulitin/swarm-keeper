import { readFileSync } from 'node:fs';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { fixture } from '../testing.js';
import { jpegParts } from './jpeg-parts.js';

const file = (name: string) => readFileSync(fixture(name));
/** Pixels as uneven as they get, the same each time. */
function noise(width: number, height: number) {
  let seed = 7;
  const next = () => (seed = (seed * 48271) % 2147483647) >> 8;
  const data = Buffer.from(Array.from({ length: width * height * 3 }, next));
  return sharp(data, { raw: { width, height, channels: 3 } });
}
/** From the first scan on: the compressed picture itself. */
const scanOf = (jpeg: Buffer) => jpeg.subarray(jpeg.indexOf(Buffer.from([0xff, 0xda])));
/** An APPn or COM segment. */
const segment = (marker: number, body: string | Buffer) => {
  const bytes = Buffer.from(body as string, 'latin1');
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(bytes.length + 2, 2);
  return Buffer.concat([head, bytes]);
};
const after = (jpeg: Buffer, ...segments: Buffer[]) =>
  Buffer.concat([jpeg.subarray(0, 2), ...segments, jpeg.subarray(2)]);

describe('jpegParts', () => {
  it('keeps the picture byte for byte, and no word about it', () => {
    const jpeg = file('exif-orient6.jpg');
    expect(jpeg.includes('Exif')).toBe(true);
    const parts = jpegParts(jpeg)!;
    expect(parts.data.includes('Exif')).toBe(false);
    expect(scanOf(parts.data).equals(scanOf(jpeg))).toBe(true);
    expect(parts).toMatchObject({ components: 3, orientation: 6, icc: null, adobe: false });
  });

  it('drops XMP, IPTC, comments, a second picture’s index and makers’ segments', async () => {
    const plain = await noise(40, 30).jpeg().toBuffer();
    const jpeg = after(
      plain,
      segment(0xe1, 'http://ns.adobe.com/xap/1.0/\0<x:xmpmeta/>'),
      segment(0xe2, 'MPF\0secret'),
      segment(0xed, 'Photoshop 3.0\0secret'),
      segment(0xeb, 'JP secret'),
      segment(0xfe, 'secret'),
    );
    const parts = jpegParts(jpeg)!;
    expect(parts.data.equals(jpegParts(plain)!.data)).toBe(true);
    expect(parts.data.includes('secret')).toBe(false);
    expect(parts).toMatchObject({ width: 40, height: 30, orientation: 1 });
  });

  it('ends where the picture ends: a motion photo’s video stays out', async () => {
    const jpeg = await noise(40, 30).jpeg().toBuffer();
    const motion = Buffer.concat([jpeg, file('clip.mp4'), jpeg]);
    expect(jpegParts(motion)!.data.equals(jpegParts(jpeg)!.data)).toBe(true);
  });

  it('passes over an end inside another segment, and over stuffed and restart bytes', async () => {
    const jpeg = await noise(300, 300).jpeg({ quality: 100 }).toBuffer();
    expect(scanOf(jpeg).includes(Buffer.from([0xff, 0x00]))).toBe(true);
    const tiny = await noise(20, 20).jpeg().toBuffer();
    const thumbnail = segment(0xe1, Buffer.concat([Buffer.from('Exif\0\0'), tiny]));
    const parts = jpegParts(after(jpeg, thumbnail))!;
    expect(parts.data.equals(jpegParts(jpeg)!.data)).toBe(true);
    expect((await sharp(parts.data).metadata()).width).toBe(300);
    const last = jpeg.length - 2;
    const restart = Buffer.from([0xff, 0xd3, 0x11]);
    const restarted = Buffer.concat([jpeg.subarray(0, last), restart, jpeg.subarray(last)]);
    expect(jpegParts(restarted)!.data.subarray(-5)).toEqual(
      Buffer.from([0xff, 0xd3, 0x11, 0xff, 0xd9]),
    );
  });

  it('knows progressive, grey and CMYK pictures', async () => {
    const progressive = await noise(40, 30).jpeg({ progressive: true }).toBuffer();
    expect(scanOf(jpegParts(progressive)!.data).equals(scanOf(progressive))).toBe(true);
    const grey = await noise(40, 30).toColourspace('b-w').jpeg().toBuffer();
    expect(jpegParts(grey)).toMatchObject({ components: 1, width: 40, height: 30 });
    const cmyk = await noise(40, 30).toColourspace('cmyk').jpeg().toBuffer();
    expect(jpegParts(cmyk)).toMatchObject({ components: 4, adobe: true });
  });

  it('gives the colour profile apart, when it fits the picture', async () => {
    const p3 = await noise(40, 30).jpeg().withIccProfile('p3').toBuffer();
    const { icc, data } = jpegParts(p3)!;
    expect(icc!.subarray(36, 40).toString('latin1')).toBe('acsp');
    expect(icc!.length).toBe(icc!.readUInt32BE(0));
    expect(data.includes('ICC_PROFILE')).toBe(false);

    const grey = await noise(40, 30).toColourspace('b-w').jpeg().toBuffer();
    const wrong = after(
      grey,
      segment(0xe2, Buffer.concat([Buffer.from('ICC_PROFILE\0\x01\x01', 'latin1'), icc!])),
    );
    expect(jpegParts(wrong)).toMatchObject({ components: 1, icc: null });
  });

  it('reads the orientation of both byte orders, and takes none from nonsense', async () => {
    const jpeg = await noise(40, 30).jpeg().toBuffer();
    const exif = (order: 'II' | 'MM', value: number) => {
      const tiff = Buffer.alloc(26);
      tiff.write(order, 'latin1');
      const u16 = (v: number, at: number) =>
        order === 'II' ? tiff.writeUInt16LE(v, at) : tiff.writeUInt16BE(v, at);
      const u32 = (v: number, at: number) =>
        order === 'II' ? tiff.writeUInt32LE(v, at) : tiff.writeUInt32BE(v, at);
      u16(42, 2);
      u32(8, 4);
      u16(1, 8);
      u16(0x0112, 10);
      u16(3, 12);
      u32(1, 14);
      u16(value, 18);
      return segment(0xe1, Buffer.concat([Buffer.from('Exif\0\0'), tiff]));
    };
    const read = (...s: Buffer[]) => jpegParts(after(jpeg, ...s))!.orientation;
    expect(read(exif('II', 8))).toBe(8);
    expect(read(exif('MM', 3))).toBe(3);
    expect(read(exif('MM', 9))).toBe(1);
    expect(read(segment(0xe1, 'Exif\0\0MM'))).toBe(1);
    expect(read()).toBe(1);
  });

  it('leaves alone what a PDF cannot hold as it is', async () => {
    const jpeg = await noise(40, 30).jpeg().toBuffer();
    expect(jpegParts(file('corrupt.jpg'))).toBeNull();
    expect(jpegParts(file('screenshot.png'))).toBeNull();
    expect(jpegParts(Buffer.alloc(0))).toBeNull();
    expect(jpegParts(jpeg.subarray(0, jpeg.length - 20))).toBeNull();
    const arithmetic = Buffer.from(jpeg);
    arithmetic[arithmetic.indexOf(Buffer.from([0xff, 0xc0])) + 1] = 0xc9;
    expect(jpegParts(arithmetic)).toBeNull();
  });
});
