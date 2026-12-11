import { describe, expect, it } from 'vitest';
import { tokenizeFile, tokenizeLine } from './highlight';

const kinds = (line: string, language: Parameters<typeof tokenizeLine>[1]): string[] =>
  tokenizeLine(line, language).map((t) => `${t.kind}:${t.text}`);

describe('tokenizeLine', () => {
  it('tints yaml keys, quoted values and trailing comments', () => {
    expect(kinds('  image: "x:1" # note', 'yaml')).toEqual([
      'plain:  ',
      'key:image:',
      'plain: ',
      'string:"x:1"',
      'plain: ',
      'comment:# note',
    ]);
  });

  it('handles list items and whole-line comments', () => {
    expect(kinds('      - "127.0.0.1:8080:80"', 'yaml')).toEqual([
      'plain:      - ',
      'string:"127.0.0.1:8080:80"',
    ]);
    expect(kinds('# Local override', 'yaml')).toEqual(['comment:# Local override']);
  });

  it('does not treat # inside quotes or glued to a word as a comment', () => {
    expect(kinds("PW='a #b'", 'dotenv')).toEqual(['key:PW', 'plain:=', "string:'a #b'"]);
    expect(kinds('url: a#b', 'yaml').some((t) => t.startsWith('comment'))).toBe(false);
  });

  it('keeps the original text whatever the language', () => {
    const lines = [
      'server {',
      '\tlisten 80; # http',
      '#!/usr/bin/env sh',
      'KEY=value',
      '## Title',
      'name = "a-${var.x}-$${y}" // note',
    ];
    for (const language of [
      'yaml',
      'caddyfile',
      'nginx',
      'shell',
      'terraform',
      'dotenv',
      'markdown',
    ] as const) {
      for (const line of lines) {
        expect(
          tokenizeLine(line, language)
            .map((t) => t.text)
            .join(''),
        ).toBe(line);
      }
    }
  });
});

describe('tokenizeLine for terraform', () => {
  it('tints block keywords, strings, interpolation and numbers', () => {
    expect(kinds('resource "hcloud_server" "web" {', 'terraform')).toEqual([
      'keyword:resource',
      'plain: ',
      'string:"hcloud_server"',
      'plain: ',
      'string:"web"',
      'plain: {',
    ]);
    expect(kinds('  name = "app-${var.env}-x"', 'terraform')).toEqual([
      'plain:  ',
      'plain:name',
      'plain: = ',
      'string:"app-',
      'interpolation:${var.env}',
      'string:-x"',
    ]);
    expect(kinds('  count = 3', 'terraform')).toContain('number:3');
  });

  it('tints booleans and null, and keeps digits inside names plain', () => {
    expect(kinds('  sensitive = true', 'terraform')).toContain('literal:true');
    expect(kinds('  x = null', 'terraform')).toContain('literal:null');
    expect(kinds('  id = hcloud_server.web1.id', 'terraform')).not.toContain('number:1');
  });

  it('only treats a block word at the line start as a keyword', () => {
    expect(kinds('  provider = aws.eu', 'terraform')).not.toContain('keyword:provider');
    expect(kinds('  id = data.aws_vpc.main.id', 'terraform')).not.toContain('keyword:data');
    expect(kinds('locals {', 'terraform')[0]).toBe('keyword:locals');
    expect(kinds('terraform {', 'terraform')[0]).toBe('keyword:terraform');
  });

  it('finds # and // comments outside strings only', () => {
    expect(kinds('  a = 1 # why', 'terraform').at(-1)).toBe('comment:# why');
    expect(kinds('  a = 1 // why', 'terraform').at(-1)).toBe('comment:// why');
    const url = kinds('  url = "https://x.example/#a"', 'terraform');
    expect(url.some((t) => t.startsWith('comment'))).toBe(false);
  });

  it('leaves an escaped dollar-brace and an unclosed interpolation as string text', () => {
    expect(kinds('  a = "$${literal}"', 'terraform')).toContain('string:"$${literal}"');
    const unclosed = kinds('  a = "${oops"', 'terraform');
    expect(unclosed.some((t) => t.startsWith('interpolation'))).toBe(false);
  });
});

describe('tokenizeFile', () => {
  const doc = [
    '# Title',
    'Plain text',
    '```sh',
    '# a comment',
    'aws ec2 create-vpc --name "x"',
    '```',
    'After',
  ];

  it('tints fenced blocks of a markdown file as shell and the rest as prose', () => {
    const tokens = tokenizeFile(doc, 'markdown');
    expect(tokens[0]).toEqual([{ text: '# Title', kind: 'key' }]);
    expect(tokens[2]).toEqual([{ text: '```sh', kind: 'comment' }]);
    expect(tokens[3]).toEqual([{ text: '# a comment', kind: 'comment' }]);
    expect(tokens[4]?.map((t) => t.kind)).toEqual(['plain', 'string']);
    expect(tokens[6]).toEqual([{ text: 'After', kind: 'plain' }]);
  });

  it('keeps the original text of every line', () => {
    expect(tokenizeFile(doc, 'markdown').map((line) => line.map((t) => t.text).join(''))).toEqual(
      doc,
    );
  });

  it('tokenizes other languages line by line', () => {
    expect(tokenizeFile(['KEY=value'], 'dotenv')).toEqual([tokenizeLine('KEY=value', 'dotenv')]);
  });
});
