import { scrub, scrubBreadcrumb, scrubEvent, stripQuery } from '@/lib/errorScrub';

describe('scrub', () => {
  it('removes phone numbers in common Armenian formats', () => {
    expect(scrub('No order for +374 91 123456')).toBe('No order for [phone]');
    expect(scrub('call 091-12-34-56 now')).toBe('call [phone] now');
    expect(scrub('(010) 55 44 33')).toBe('[phone]');
  });

  it('removes 6-digit sign-in codes but keeps short numbers', () => {
    expect(scrub('code 482913 rejected')).toBe('code [code] rejected');
    expect(scrub('Order #42 failed with 500')).toBe('Order #42 failed with 500');
  });

  it('removes tokens, secrets and e-mail addresses', () => {
    expect(scrub('Authorization: Bearer abc.def-123')).toBe('Authorization: Bearer [token]');
    expect(scrub('Basic dXNlcjpwYXNzd29yZA==')).toBe('Basic [credentials]');
    expect(scrub('token=s3cr3t&x=1')).toBe('token=[redacted]&x=1');
    expect(scrub('session 9f8e7d6c5b4a39281706f5e4d3c2b1a0 expired')).toBe('session [token] expired');
    expect(scrub('push ExponentPushToken[xxxxxxxxxxxxxxxxxxxxxx] failed')).toBe('push [push token] failed');
    expect(scrub('mail anna.k@example.am bounced')).toBe('mail [email] bounced');
  });

  it('removes map coordinates', () => {
    expect(scrub('pin at 40.18111, 44.51361')).toBe('pin at [coord], [coord]');
    expect(scrub('lat=40.1811&lng=44.5136')).toBe('lat=[redacted]&lng=[redacted]');
    expect(scrub('-12.34567')).toBe('[coord]');
  });

  it('drops query strings and fragments from addresses', () => {
    expect(scrub('GET https://api.havaqarar.am/photos/3?sig=abc&exp=1 failed')).toBe(
      'GET https://api.havaqarar.am/photos/3 failed',
    );
    expect(scrub('havaqarar://payment-return?order=12#x')).toBe('havaqarar://payment-return');
  });

  it('keeps ordinary messages readable', () => {
    expect(scrub("Cannot read property 'map' of undefined")).toBe("Cannot read property 'map' of undefined");
    expect(scrub('version 1.0.0')).toBe('version 1.0.0');
  });
});

describe('stripQuery', () => {
  it('cuts everything after ? or #', () => {
    expect(stripQuery('/orders/5?phone=1#top')).toBe('/orders/5');
    expect(stripQuery('/orders/5')).toBe('/orders/5');
  });
});

describe('scrubBreadcrumb', () => {
  it('drops taps', () => {
    expect(scrubBreadcrumb({ category: 'touch', message: 'Tapped Anna Petrosyan' })).toBeNull();
    expect(scrubBreadcrumb({ category: 'ui.click', message: 'x' })).toBeNull();
  });

  it('keeps only method, path and status of requests', () => {
    const crumb = scrubBreadcrumb({
      type: 'http',
      category: 'fetch',
      data: {
        method: 'POST',
        url: 'https://api.havaqarar.am/auth/verify?phone=37491123456',
        status_code: 400,
        body: '{"phone":"+37491123456","code":"123456"}',
        request_body_size: 40,
      },
    });
    expect(crumb).toEqual({
      type: 'http',
      category: 'fetch',
      data: { method: 'POST', url: 'https://api.havaqarar.am/auth/verify', status_code: 400 },
    });
  });

  it('keeps route names without parameters on navigation', () => {
    const crumb = scrubBreadcrumb({
      category: 'navigation',
      data: { from: '/order/new?address=Abovyan%2012', to: '/order/map?lat=40.18&lng=44.51', params: { notes: 'x' } },
    });
    expect(crumb?.data).toEqual({ from: '/order/new', to: '/order/map' });
  });

  it('keeps console messages scrubbed and drops their arguments', () => {
    const crumb = scrubBreadcrumb({
      category: 'console',
      message: 'sign in failed for +374 91 123456',
      data: { arguments: [{ phone: '+37491123456' }] },
    });
    expect(crumb).toEqual({ category: 'console', message: 'sign in failed for [phone]' });
  });

  it('drops private keys from other breadcrumbs', () => {
    const crumb = scrubBreadcrumb({
      category: 'app',
      message: 'saved',
      data: { screen: 'order', address: 'Abovyan 12', notes: 'dog', name: 'Anna', count: 2, lat: 40.1, latitude: 40.1, platform: 'ios' },
    });
    expect(crumb?.data).toEqual({ screen: 'order', count: 2, platform: 'ios' });
  });
});

describe('scrubEvent', () => {
  const event = {
    event_id: 'abc',
    message: 'failed for anna@example.am',
    exception: {
      values: [
        {
          type: 'Error',
          value: 'No cleaner at 40.18111, 44.51361 for +374 91 123456',
          stacktrace: {
            frames: [{ filename: 'app:///index.bundle?platform=ios&dev=false', lineno: 1, vars: { phone: '1' } }],
          },
        },
      ],
    },
    breadcrumbs: [
      { category: 'touch', message: 'Tapped' },
      { category: 'console', message: 'code 123456', data: { arguments: ['x'] } },
    ],
    request: { url: 'https://api.havaqarar.am/orders?sig=abc', data: '{"notes":"x"}', headers: { Authorization: 'x' } },
    user: { id: '5', ip_address: '1.2.3.4', username: 'Anna' },
    server_name: "Anna's iPhone",
    tags: { app_version: '1.0.0', language: 'hy', phone: '+37491123456' },
    extra: { address: 'Abovyan 12', orderId: 12, nested: { notes: 'dog', note2: 'call +374 91 123456' } },
    contexts: {
      device: { name: "Anna's iPhone", model: 'iPhone15,2', family: 'iOS' },
      os: { name: 'iOS', version: '18.0' },
      app: { app_name: 'Havaqarar', app_version: '1.0.0' },
      react: { componentStack: '\n    at OrderScreen' },
    },
  };

  const out = scrubEvent(event);

  it('scrubs the message and exception text', () => {
    expect(out.message).toBe('failed for [email]');
    expect(out.exception.values[0].value).toBe('No cleaner at [coord], [coord] for [phone]');
  });

  it('removes query strings and local variables from stack frames', () => {
    expect(out.exception.values[0].stacktrace.frames[0]).toEqual({ filename: 'app:///index.bundle', lineno: 1 });
  });

  it('filters and scrubs breadcrumbs', () => {
    expect(out.breadcrumbs).toEqual([{ category: 'console', message: 'code [code]' }]);
  });

  it('keeps only the request address without its query string', () => {
    expect(out.request).toEqual({ url: 'https://api.havaqarar.am/orders' });
  });

  it('never sends the user or the device name', () => {
    expect(out).not.toHaveProperty('user');
    expect(out).not.toHaveProperty('server_name');
    expect(out.contexts.device).toEqual({ model: 'iPhone15,2', family: 'iOS' });
  });

  it('keeps useful tags and contexts, drops private ones', () => {
    expect(out.tags).toEqual({ app_version: '1.0.0', language: 'hy' });
    expect(out.extra).toEqual({ orderId: 12, nested: { note2: 'call [phone]' } });
    expect(out.contexts.os).toEqual({ name: 'iOS', version: '18.0' });
    expect(out.contexts.app).toEqual({ app_name: 'Havaqarar', app_version: '1.0.0' });
    expect(out.contexts.react).toEqual({ componentStack: '\n    at OrderScreen' });
  });

  it('does not change the original event', () => {
    expect(event.user.username).toBe('Anna');
    expect(event.exception.values[0].value).toContain('+374');
  });

  it('handles a structured message', () => {
    expect(scrubEvent({ message: { message: 'code %s', formatted: 'code 123456', params: ['123456'] } }).message).toEqual({
      message: 'code %s',
      formatted: 'code [code]',
    });
  });
});
