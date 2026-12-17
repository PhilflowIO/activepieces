import { isNil } from '@activepieces/pieces-framework';
import { NextcloudApiError, NextcloudAuthProps, nextcloudClient } from '../common/client';

export const filesDav = {
  list,
  stat,
  parseXml,
  parseMultistatus,
  toEntry,
  fileIdFromHeader,
  isNotFound,
};

async function list({ auth, user, path }: { auth: NextcloudAuthProps; user: string; path: string }): Promise<FolderListing> {
  const folder = nextcloudClient.normalizePath(path);
  const resources = await propfind({ auth, user, path: folder, depth: '1' });
  const entries = resources.map((resource) => toEntry({ auth, resource }));
  const self = entries.find((entry) => entry.path === folder);
  if (!isNil(self) && self.type !== 'folder') {
    throw new NextcloudApiError({ status: 0, message: `${folder} is a file, not a folder.` });
  }
  return {
    folder: self,
    entries: entries
      .filter((entry) => entry.path !== folder)
      .sort((left, right) => (left.type === right.type ? left.name.localeCompare(right.name) : left.type === 'folder' ? -1 : 1)),
  };
}

async function stat({ auth, user, path }: { auth: NextcloudAuthProps; user: string; path: string }): Promise<FileEntry | undefined> {
  try {
    const resources = await propfind({ auth, user, path, depth: '0' });
    const first = resources[0];
    return isNil(first) ? undefined : toEntry({ auth, resource: first });
  } catch (error) {
    if (isNotFound(error)) {
      return undefined;
    }
    throw error;
  }
}

async function propfind({ auth, user, path, depth }: { auth: NextcloudAuthProps; user: string; path: string; depth: '0' | '1' }): Promise<DavResource[]> {
  const response = await nextcloudClient.send({
    auth,
    method: 'PROPFIND',
    url: nextcloudClient.davFilesUrl({ auth, user, path }),
    headers: { Depth: depth, 'Content-Type': 'application/xml; charset=utf-8', Accept: 'application/xml' },
    body: PROPFIND_BODY,
    responseType: 'text',
    maxBytes: MAX_LISTING_BYTES,
  });
  return parseMultistatus(typeof response.body === 'string' ? response.body : '');
}

function parseMultistatus(xml: string): DavResource[] {
  const root = parseXml(xml);
  const multistatus = root.children.find((node) => is({ node, ns: DAV, local: 'multistatus' }));
  if (isNil(multistatus)) {
    throw new NextcloudApiError({ status: 0, message: 'Nextcloud answered with something that is not a WebDAV listing. Check the Nextcloud address.' });
  }
  return multistatus.children
    .filter((node) => is({ node, ns: DAV, local: 'response' }))
    .flatMap((response) => {
      const href = childText({ node: response, ns: DAV, local: 'href' }).trim();
      if (href.length === 0) {
        return [];
      }
      const props = response.children
        .filter((node) => is({ node, ns: DAV, local: 'propstat' }))
        .filter((propstat) => {
          const status = childText({ node: propstat, ns: DAV, local: 'status' });
          return status.length === 0 || /\s2\d\d(\s|$)/.test(status);
        })
        .flatMap((propstat) => propstat.children.filter((node) => is({ node, ns: DAV, local: 'prop' })))
        .flatMap((prop) => prop.children);
      return [{ href, props }];
    });
}

function toEntry({ auth, resource }: { auth: NextcloudAuthProps; resource: DavResource }): FileEntry {
  const path = pathFromHref(resource.href);
  const prop = ({ ns, local }: { ns: string; local: string }): XmlNode | undefined => resource.props.find((node) => is({ node, ns, local }));
  const text = ({ ns, local }: { ns: string; local: string }): string | undefined => {
    const value = prop({ ns, local })?.text.trim();
    return isNil(value) || value.length === 0 ? undefined : value;
  };
  const isFolder = prop({ ns: DAV, local: 'resourcetype' })?.children.some((node) => is({ node, ns: DAV, local: 'collection' })) ?? false;
  const fileId = text({ ns: OC, local: 'fileid' });
  const size = isFolder ? toNumber(text({ ns: OC, local: 'size' })) : toNumber(text({ ns: DAV, local: 'getcontentlength' }) ?? text({ ns: OC, local: 'size' }));
  const modified = text({ ns: DAV, local: 'getlastmodified' });
  const modifiedMs = isNil(modified) ? NaN : Date.parse(modified);
  const segments = path.split('/').filter((segment) => segment.length > 0);
  return {
    name: segments[segments.length - 1] ?? '',
    path,
    type: isFolder ? 'folder' : 'file',
    size,
    contentType: isFolder ? undefined : text({ ns: DAV, local: 'getcontenttype' }),
    lastModified: Number.isNaN(modifiedMs) ? undefined : new Date(modifiedMs).toISOString(),
    etag: text({ ns: DAV, local: 'getetag' })?.replace(/^(W\/)?"|"$/g, ''),
    fileId,
    favorite: text({ ns: OC, local: 'favorite' }) === '1',
    url: isNil(fileId) ? nextcloudClient.webUrl({ auth, path: `/index.php/apps/files/?dir=${encodeURIComponent(isFolder ? path : parentOf(path))}` }) : nextcloudClient.webUrl({ auth, path: `/index.php/f/${fileId}` }),
  };
}

function pathFromHref(href: string): string {
  const pathname = /^https?:\/\//i.test(href) ? new URL(href).pathname : href;
  const marker = pathname.indexOf(FILES_MARKER);
  const rest = marker >= 0 ? pathname.slice(marker + FILES_MARKER.length).split('/').slice(1) : pathname.split('/');
  const decoded = rest.filter((segment) => segment.length > 0).map((segment) => safeDecode(segment));
  return `/${decoded.join('/')}`;
}

function parentOf(path: string): string {
  const segments = path.split('/').filter((segment) => segment.length > 0);
  return `/${segments.slice(0, -1).join('/')}`;
}

function fileIdFromHeader(value: string | undefined): string | undefined {
  const digits = isNil(value) ? undefined : /^(\d+)/.exec(value.trim())?.[1];
  return isNil(digits) ? undefined : String(Number(digits));
}

function isNotFound(error: unknown): boolean {
  return error instanceof NextcloudApiError && error.status === 404;
}

function parseXml(xml: string): XmlNode {
  const root: XmlNode = { ns: '', local: '#document', children: [], text: '' };
  const stack: Frame[] = [{ node: root, scope: { xml: XML_NS } }];
  let index = 0;
  while (index < xml.length) {
    const top = stack[stack.length - 1];
    const open = xml.indexOf('<', index);
    if (open < 0) {
      top.node.text += decodeEntities(xml.slice(index));
      break;
    }
    if (open > index) {
      top.node.text += decodeEntities(xml.slice(index, open));
    }
    if (xml.startsWith('<![CDATA[', open)) {
      const close = requireIndex({ xml, needle: ']]>', from: open + 9 });
      top.node.text += xml.slice(open + 9, close);
      index = close + 3;
    } else if (xml.startsWith('<!--', open)) {
      index = requireIndex({ xml, needle: '-->', from: open + 4 }) + 3;
    } else if (xml.startsWith('<?', open)) {
      index = requireIndex({ xml, needle: '?>', from: open + 2 }) + 2;
    } else if (xml.startsWith('<!', open)) {
      index = requireIndex({ xml, needle: '>', from: open + 2 }) + 1;
    } else if (xml.startsWith('</', open)) {
      index = requireIndex({ xml, needle: '>', from: open + 2 }) + 1;
      if (stack.length > 1) {
        stack.pop();
      }
    } else {
      const close = tagEnd({ xml, from: open + 1 });
      const selfClosing = xml[close - 1] === '/';
      const tag = parseTag(xml.slice(open + 1, selfClosing ? close - 1 : close));
      const scope = Object.keys(tag.namespaces).length === 0 ? top.scope : { ...top.scope, ...tag.namespaces };
      const separator = tag.name.indexOf(':');
      const prefix = separator >= 0 ? tag.name.slice(0, separator) : '';
      const node: XmlNode = { ns: scope[prefix] ?? '', local: separator >= 0 ? tag.name.slice(separator + 1) : tag.name, children: [], text: '' };
      top.node.children.push(node);
      if (!selfClosing) {
        stack.push({ node, scope });
      }
      index = close + 1;
    }
  }
  return root;
}

function requireIndex({ xml, needle, from }: { xml: string; needle: string; from: number }): number {
  const found = xml.indexOf(needle, from);
  if (found < 0) {
    throw malformed();
  }
  return found;
}

function tagEnd({ xml, from }: { xml: string; from: number }): number {
  let quote: string | undefined;
  for (let position = from; position < xml.length; position += 1) {
    const char = xml[position];
    if (!isNil(quote)) {
      if (char === quote) {
        quote = undefined;
      }
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === '>') {
      return position;
    } else if (char === '<') {
      throw malformed();
    }
  }
  throw malformed();
}

function parseTag(body: string): { name: string; namespaces: Record<string, string> } {
  const nameEnd = firstSpace({ text: body, from: 0 });
  const name = body.slice(0, nameEnd);
  if (name.length === 0) {
    throw malformed();
  }
  const namespaces: Record<string, string> = {};
  let position = nameEnd;
  while (position < body.length) {
    position = skipSpace({ text: body, from: position });
    if (position >= body.length) {
      break;
    }
    const equals = body.indexOf('=', position);
    if (equals < 0) {
      throw malformed();
    }
    const attribute = body.slice(position, equals).trim();
    const valueStart = skipSpace({ text: body, from: equals + 1 });
    const quote = body[valueStart];
    if (quote !== '"' && quote !== "'") {
      throw malformed();
    }
    const valueEnd = body.indexOf(quote, valueStart + 1);
    if (valueEnd < 0) {
      throw malformed();
    }
    if (attribute === 'xmlns' || attribute.startsWith('xmlns:')) {
      namespaces[attribute === 'xmlns' ? '' : attribute.slice(6)] = decodeEntities(body.slice(valueStart + 1, valueEnd));
    }
    position = valueEnd + 1;
  }
  return { name, namespaces };
}

function firstSpace({ text, from }: { text: string; from: number }): number {
  let position = from;
  while (position < text.length && !WHITESPACE.has(text[position])) {
    position += 1;
  }
  return position;
}

function skipSpace({ text, from }: { text: string; from: number }): number {
  let position = from;
  while (position < text.length && WHITESPACE.has(text[position])) {
    position += 1;
  }
  return position;
}

function malformed(): NextcloudApiError {
  return new NextcloudApiError({ status: 0, message: 'Nextcloud answered with something that is not a WebDAV listing. Check the Nextcloud address.' });
}

function decodeEntities(value: string): string {
  if (!value.includes('&')) {
    return value;
  }
  return value.replace(/&(#x[0-9a-fA-F]{1,6}|#\d{1,7}|amp|lt|gt|quot|apos);/g, (whole, entity: string) => {
    if (entity.startsWith('#')) {
      const code = entity.startsWith('#x') ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
      return code <= MAX_CODE_POINT ? String.fromCodePoint(code) : whole;
    }
    return NAMED_ENTITIES[entity] ?? whole;
  });
}

function is({ node, ns, local }: { node: XmlNode; ns: string; local: string }): boolean {
  return node.ns === ns && node.local === local;
}

function childText({ node, ns, local }: { node: XmlNode; ns: string; local: string }): string {
  return node.children.find((child) => is({ node: child, ns, local }))?.text ?? '';
}

function toNumber(value: string | undefined): number | undefined {
  if (isNil(value)) {
    return undefined;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

const DAV = 'DAV:';
const OC = 'http://owncloud.org/ns';
const NC = 'http://nextcloud.org/ns';
const XML_NS = 'http://www.w3.org/XML/1998/namespace';
const FILES_MARKER = '/remote.php/dav/files/';
const MAX_LISTING_BYTES = 20 * 1024 * 1024;
const NAMED_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const WHITESPACE = new Set([' ', '\t', '\n', '\r']);
const MAX_CODE_POINT = 0x10ffff;
const PROPFIND_BODY = `<?xml version="1.0" encoding="UTF-8"?>
<d:propfind xmlns:d="${DAV}" xmlns:oc="${OC}" xmlns:nc="${NC}">
  <d:prop>
    <d:getlastmodified/>
    <d:getcontentlength/>
    <d:getcontenttype/>
    <d:resourcetype/>
    <d:getetag/>
    <oc:fileid/>
    <oc:size/>
    <oc:favorite/>
  </d:prop>
</d:propfind>`;

export type FileEntry = {
  name: string;
  path: string;
  type: 'file' | 'folder';
  size: number | undefined;
  contentType: string | undefined;
  lastModified: string | undefined;
  etag: string | undefined;
  fileId: string | undefined;
  favorite: boolean;
  url: string;
};

export type FolderListing = {
  folder: FileEntry | undefined;
  entries: FileEntry[];
};

export type XmlNode = {
  ns: string;
  local: string;
  children: XmlNode[];
  text: string;
};

export type DavResource = {
  href: string;
  props: XmlNode[];
};

type Frame = {
  node: XmlNode;
  scope: Record<string, string>;
};
