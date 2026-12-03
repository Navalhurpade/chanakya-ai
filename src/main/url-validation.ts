function isPrivateOrLocalHost(hostname: string) {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const mappedIpv4 = host.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (mappedIpv4) return isPrivateOrLocalHost(mappedIpv4[1]);
  const mappedHex = host.match(/^::ffff:([a-f\d]{1,4}):([a-f\d]{1,4})$/);
  if (mappedHex) {
    const address =
      (Number.parseInt(mappedHex[1], 16) << 16) |
      Number.parseInt(mappedHex[2], 16);
    return isPrivateOrLocalHost(
      [
        (address >>> 24) & 255,
        (address >>> 16) & 255,
        (address >>> 8) & 255,
        address & 255,
      ].join('.'),
    );
  }
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.lan') ||
    host.endsWith('.home') ||
    host === '::' ||
    host === '::1' ||
    /^fe[89ab][a-f\d]:/.test(host) ||
    /^f[cd][a-f\d]{2}:/.test(host)
  ) {
    return true;
  }

  const octets = host.split('.').map(Number);
  if (
    octets.length !== 4 ||
    octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)
  ) {
    return false;
  }
  const [first, second] = octets;
  return (
    first === 0 ||
    first === 10 ||
    first === 127 ||
    (first === 169 && second === 254) ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    (first === 100 && second >= 64 && second <= 127) ||
    first >= 224
  );
}

export function validatePublicWebPageUrl(rawUrl: string) {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error('Enter a valid webpage URL.');
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Webpage URLs must use HTTP or HTTPS.');
  }
  if (url.username || url.password) {
    throw new Error('Webpage URLs cannot contain credentials.');
  }
  if (isPrivateOrLocalHost(url.hostname)) {
    throw new Error('Local and private network URLs cannot be scraped.');
  }
  return url.toString();
}

export function validateHttpEndpoint(
  rawUrl: string | undefined,
  allowPrivateNetwork: boolean,
  endpointName: string,
  trimTrailingSlashes = true,
) {
  if (!rawUrl) throw new Error(`A URL is required for the ${endpointName}.`);

  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error(`Enter a valid ${endpointName} URL.`);
  }

  if (url.username || url.password || url.search || url.hash) {
    throw new Error(
      'The URL cannot contain credentials, query parameters, or a fragment.',
    );
  }

  const privateHost = isPrivateOrLocalHost(url.hostname);
  if (privateHost && !allowPrivateNetwork) {
    throw new Error(
      'Local and private network URLs are blocked by default. Enable the private-network option only if you trust this endpoint.',
    );
  }
  if (
    url.protocol !== 'https:' &&
    !(url.protocol === 'http:' && privateHost && allowPrivateNetwork)
  ) {
    throw new Error(`${endpointName} URLs must use HTTPS.`);
  }
  const validatedUrl = url.toString();
  return trimTrailingSlashes ? validatedUrl.replace(/\/+$/, '') : validatedUrl;
}
