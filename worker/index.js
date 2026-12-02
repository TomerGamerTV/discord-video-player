// Cloudflare Worker port of app.js, served at tomergamertv.com/tubecord (see wrangler.jsonc).
import render from './template.js';
import config from '../config.json';

const BASE = '/tubecord';
const DB_URL = 'https://raw.githubusercontent.com/TomerGamerTV/database/main/discord_cdn_links.txt';
const VIDEO_TYPES = { mp4: 'video/mp4', webm: 'video/webm', ogg: 'video/ogg', mov: 'video/quicktime' };
const PASS_HEADERS = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'cache-control'];

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === BASE) return Response.redirect(`${url.origin}${BASE}/${url.search}`, 301);
    const path = url.pathname.slice(BASE.length); // "/..." relative to the app root

    if (path.startsWith('/assets/')) {
      return env.ASSETS.fetch(new URL(path.slice('/assets'.length), url.origin), request);
    }
    if (path.startsWith('/dummy/')) {
      return env.ASSETS.fetch(new URL('/videos/dummyvideo.mp4', url.origin), request);
    }

    if (path === '/') {
      const link = await getRandomLink(env);
      if (!link) return new Response('Failed to get a working video link. Please try again later.', { status: 500 });
      const html = render({
        name: config.NAME,
        slogan: config.SLOGAN,
        version: env.COMMIT ? env.COMMIT.substring(0, 7) : 'unknown',
        link,
        videoFormat: VIDEO_TYPES[link.split('?')[0].split('.').pop().toLowerCase()] || 'video/mp4',
        pageContent: config.PAGE_CONTENT,
        commitHash: env.COMMIT || null,
      });
      return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } });
    }

    if (path === '/api/link') {
      const link = await getRandomLink(env);
      return link ? new Response(link) : new Response('Failed to get link', { status: 500 });
    }

    if (path === '/api/check-video') {
      // The page passes either a Discord URL or our own "stream?url=..." proxy URL; check the Discord URL directly.
      let target = url.searchParams.get('url') || '';
      try { target = new URL(target, url).searchParams.get('url') || target; } catch {}
      if (!isAllowedDiscordUrl(target)) return Response.json({ error: 'Video unavailable', message: 'Unsupported URL' });
      try {
        const res = await fetch(target, { method: 'HEAD', headers: upstreamHeaders() });
        const mime = res.headers.get('content-type');
        if (res.status !== 200 || (mime && !Object.values(VIDEO_TYPES).includes(mime))) {
          return Response.json({
            error: 'Video unavailable',
            message: `Unfortunately, this video has either been deleted or is not supported on your device. Received mimeType: ${mime} (HTTP status code: ${res.status})`,
          });
        }
        return Response.json({ success: true });
      } catch (err) {
        return Response.json({ error: 'API Error', message: String(err) });
      }
    }

    if (path === '/stream' && (request.method === 'GET' || request.method === 'HEAD')) {
      const videoUrl = url.searchParams.get('url');
      if (!videoUrl) return Response.json({ error: 'Missing url' }, { status: 400 });
      if (!isAllowedDiscordUrl(videoUrl)) {
        return Response.json({ error: 'Unsupported host', message: 'Only Discord CDN URLs are allowed' }, { status: 400 });
      }
      try {
        const upstream = await fetch(videoUrl, { method: request.method, headers: upstreamHeaders(request.headers.get('range')) });
        if (!upstream.ok && upstream.status !== 206) {
          return Response.json({ error: 'Upstream error', message: `Discord returned ${upstream.status}` }, { status: upstream.status });
        }
        const headers = new Headers({ 'access-control-allow-origin': '*' });
        for (const h of PASS_HEADERS) { const v = upstream.headers.get(h); if (v) headers.set(h, v); }
        return new Response(upstream.body, { status: upstream.status, headers });
      } catch (err) {
        return Response.json({ error: 'Proxy error', message: String(err) }, { status: 502 });
      }
    }

    return new Response('Not found', { status: 404 });
  },
};

async function getRandomLink(env, retries = 5) {
  let lines;
  try {
    const res = await fetch(DB_URL, { cf: { cacheTtl: 300, cacheEverything: true } });
    lines = (await res.text()).split(/\r?\n/).filter(l => l.trim() !== '');
  } catch (err) {
    console.error('Failed to fetch the database:', err);
    return null;
  }
  for (let i = 0; i < retries && lines.length; i++) {
    const link = lines[Math.floor(Math.random() * lines.length)].trim();
    const finalLink = (await refreshLink(env, link)) || link;
    try {
      const res = await fetch(finalLink, { method: 'HEAD' });
      if (res.ok) return finalLink;
      console.warn(`Link ${finalLink} returned ${res.status}. Retrying...`);
    } catch (err) {
      console.warn(`Error checking link ${finalLink}: ${err}. Retrying...`);
    }
  }
  return null;
}

async function refreshLink(env, originalUrl) {
  if (!env.DISCORD_TOKEN) return null;
  try {
    const res = await fetch('https://discord.com/api/v9/attachments/refresh-urls', {
      method: 'POST',
      headers: { Authorization: env.DISCORD_TOKEN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ attachment_urls: [originalUrl] }),
    });
    if (!res.ok) {
      console.error(`Failed to refresh link: ${res.status} ${await res.text()}`);
      return null;
    }
    const data = await res.json();
    return data.refreshed_urls?.[0]?.refreshed || null;
  } catch (err) {
    console.error('Error refreshing link:', err);
    return null;
  }
}

function isAllowedDiscordUrl(u) {
  try {
    return ['cdn.discordapp.com', 'media.discordapp.net'].includes(new URL(u).hostname);
  } catch {
    return false;
  }
}

function upstreamHeaders(range) {
  const headers = {
    referer: 'https://discord.com/',
    'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  };
  if (range) headers.range = range;
  return headers;
}
