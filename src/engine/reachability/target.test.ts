import { describe, expect, it } from 'vitest';
import { parseTarget } from './target';

describe('parseTarget', () => {
  it('parses a full URL', () => {
    expect(parseTarget('  HTTPS://Api.Example.com:8443/users?x=1#top ')).toEqual({
      scheme: 'https',
      host: 'api.example.com',
      port: 8443,
      path: '/users',
      display: 'https://api.example.com:8443/users',
    });
  });

  it('uses default ports and hides them in the display form', () => {
    expect(parseTarget('https://example.com')).toMatchObject({
      port: 443,
      path: '/',
      display: 'https://example.com',
    });
    expect(parseTarget('http://example.com:80')).toMatchObject({
      port: 80,
      display: 'http://example.com',
    });
    expect(parseTarget('redis://cache')).toMatchObject({ scheme: 'redis', port: 6379 });
    expect(parseTarget('mysql://db')).toMatchObject({ port: 3306 });
    expect(parseTarget('mongodb://db')).toMatchObject({ port: 27017 });
  });

  it('maps postgresql to postgres and never keeps credentials', () => {
    const parsed = parseTarget('postgresql://app:s3cret@postgres:5432/app');
    expect(parsed).toEqual({
      scheme: 'postgres',
      host: 'postgres',
      port: 5432,
      path: '/app',
      display: 'postgres://postgres/app',
    });
    expect(JSON.stringify(parsed)).not.toContain('s3cret');
  });

  it('parses ssh in both forms', () => {
    const expected = {
      scheme: 'ssh',
      host: '203.0.113.2',
      port: 22,
      path: '/',
      display: 'ssh://203.0.113.2',
    };
    expect(parseTarget('ssh root@203.0.113.2')).toEqual(expected);
    expect(parseTarget('ssh://root@203.0.113.2')).toEqual(expected);
    expect(parseTarget('ssh 203.0.113.2:2222')).toMatchObject({
      port: 2222,
      display: 'ssh://203.0.113.2:2222',
    });
  });

  it('treats host:port as tcp and a bare host as http', () => {
    expect(parseTarget('postgres:5432')).toMatchObject({
      scheme: 'tcp',
      host: 'postgres',
      port: 5432,
    });
    expect(parseTarget('localhost')).toMatchObject({ scheme: 'http', host: 'localhost', port: 80 });
    expect(parseTarget('example.com/health')).toMatchObject({ scheme: 'http', path: '/health' });
  });

  it.each([
    ['', 'Enter where the request goes, e.g. https://api.example.com or postgres:5432.'],
    ['   ', 'Enter where the request goes, e.g. https://api.example.com or postgres:5432.'],
    [
      'ftp://x.com',
      'Unknown scheme "ftp". Supported: http, https, ssh, tcp, postgres, mysql, redis, mongodb.',
    ],
    ['tcp://db-1', 'tcp:// needs a port, e.g. tcp://db-1:5432.'],
    ['http://bad_host', '"bad_host" isn\'t a valid host name or IPv4 address.'],
    ['http://-x.com', '"-x.com" isn\'t a valid host name or IPv4 address.'],
  ])('rejects %j', (input, message) => {
    expect(parseTarget(input)).toBe(message);
  });

  it.each(['db:0', 'db:65536', 'http://db:abc'])('rejects the port in %j', (input) => {
    expect(parseTarget(input)).toMatch(/isn't a valid port/);
  });
});
