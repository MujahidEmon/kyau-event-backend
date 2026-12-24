import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { v2 as cloudinary } from 'cloudinary';

vi.mock('../src/config/cloudinary.js', () => ({
  isCloudinaryConfigured: () => true,
  getCloudinary: async () => cloudinary,
}));

const { readPrivate } = await import('../src/modules/media/media.provider.js');

const asset = {
  cloudinaryPublicId: 'kyau-events/profile_photo/u1/abc',
  resourceType: 'image',
  format: 'jpg',
  bytes: 3_000_000,
};
const reply = (text, ok = true) => ({
  ok,
  headers: new Headers({ 'content-type': 'image/jpeg' }),
  arrayBuffer: async () => new TextEncoder().encode(text).buffer,
});

describe('profile photo size', () => {
  let fetchMock;

  beforeEach(() => {
    cloudinary.config({ cloud_name: 'demo', api_key: 'key', api_secret: 'secret' });
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('asks for a signed, scaled-down private version of a large photo', async () => {
    fetchMock.mockResolvedValueOnce(reply('small'));
    const file = await readPrivate(asset, { maxEdge: 512 });
    expect(file.buffer.toString()).toBe('small');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const url = fetchMock.mock.calls[0][0];
    expect(url).toMatch(/^https:\/\/res\.cloudinary\.com\/demo\/image\/private\/s--[\w-]+--\//);
    expect(url).toContain('c_limit,h_512,w_512');
    expect(url).toContain('kyau-events/profile_photo/u1/abc.jpg');
  });

  it('falls back to the stored file when the small version fails', async () => {
    fetchMock.mockResolvedValueOnce(reply('', false)).mockResolvedValueOnce(reply('original'));
    const file = await readPrivate(asset, { maxEdge: 512 });
    expect(file.buffer.toString()).toBe('original');
  });

  it('sends small photos and other files as stored', async () => {
    fetchMock.mockResolvedValue(reply('original'));
    await readPrivate({ ...asset, bytes: 50_000 }, { maxEdge: 512 });
    await readPrivate(asset);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const [url] of fetchMock.mock.calls) expect(url).not.toContain('w_512');
  });
});
