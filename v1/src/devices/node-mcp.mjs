import { readBodyBuffer } from '../http-body.mjs';

const DEFAULT_CAD_CONFIG = {
  device: 'my-pc',
  dir: 'C:\\Users\\me\\cad',
};

const DEFAULT_BLENDER_EXE = 'C:\\Program Files\\Blender Foundation\\Blender 5.3\\blender.exe';

function jsonRpcError(id, code, message) {
  return {
    jsonrpc: '2.0',
    id: id ?? null,
    error: {
      code,
      message,
    },
  };
}

function jsonRpcResult(id, result) {
  return {
    jsonrpc: '2.0',
    id: id ?? null,
    result,
  };
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);

  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(body),
  });

  res.end(body);
}

function sendNoContent(res) {
  res.writeHead(204);
  res.end();
}

async function readJsonBody(req) {
  const raw = (await readBodyBuffer(req)).toString('utf8'); // capped: a body over the limit throws with status 413

  if (!raw) {
    return {};
  }

  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new Error(`Invalid JSON body: ${err.message}`);
  }
}

function normalizeProfile(urlObj) {
  const profile = urlObj?.searchParams?.get('profile') || 'all';

  if (profile === 'pc_node' || profile === 'cadquery' || profile === 'all') {
    return profile;
  }

  return 'all';
}

function escapePowerShellSingleQuoted(value) {
  return String(value ?? '').replace(/'/g, "''");
}

function safePowerShellPath(value) {
  const path = String(value ?? '').trim();

  if (!path) {
    return '';
  }

  return path.replace(/[\r\n]+/g, '');
}

function safeParamKey(key) {
  const value = String(key ?? '').trim();

  if (!/^[A-Za-z0-9_-]+$/.test(value)) {
    return null;
  }

  return value;
}

function safeParamValue(value) {
  const text = String(value ?? '').trim();

  if (!text) {
    return '';
  }

  const sanitized = text
    .replace(/[\r\n]+/g, ' ')
    .replace(/[;|&<>`$(){}[\]]/g, '');

  return sanitized;
}

function getDevices(nodeHub) {
  if (typeof nodeHub?.listDevices === 'function') {
    return nodeHub.listDevices();
  }

  if (typeof nodeHub?.getDevices === 'function') {
    return nodeHub.getDevices();
  }

  if (typeof nodeHub?.list === 'function') {
    return nodeHub.list();
  }

  if (Array.isArray(nodeHub?.devices)) {
    return nodeHub.devices;
  }

  if (Array.isArray(nodeHub?.paired)) {
    return nodeHub.paired;
  }

  return [];
}

function isDeviceOnline(nodeHub, device) {
  if (!device) {
    return false;
  }

  if (typeof nodeHub?.isOnline === 'function') {
    const id = device?.id ?? device?.name ?? device?.deviceId ?? device;
    return Boolean(nodeHub.isOnline(id));
  }

  if (typeof device.online === 'boolean') {
    return device.online;
  }

  if (typeof device.isOnline === 'boolean') {
    return device.isOnline;
  }

  if (typeof device.status === 'string') {
    return device.status.toLowerCase() === 'online';
  }

  return false;
}

function resolveDevice(nodeHub, cadConfig, requested) {
  const requestedId =
    typeof requested === 'string'
      ? requested
      : requested?.id ?? requested?.name ?? requested?.deviceId ?? requested?.device ?? requested;

  const candidate = requestedId || cadConfig.device;

  if (typeof nodeHub?.firstOnline === 'function') {
    const device = nodeHub.firstOnline(candidate);
    if (device) return device;
  }

  throw new Error(
    `No paired PC node is currently online${candidate ? ` (requested: ${candidate})` : ''}. ` +
    'Start the Neon PC tray/node on Windows or pair it in Settings > Devices.'
  );
}

const PC_NODE_TOOLS = [
  {
    name: 'pc_list_devices',
    description: 'List paired Windows/Linux PC nodes and their online status.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'pc_run',
    description: 'Run a shell/PowerShell command on a paired PC node.',
    inputSchema: {
      type: 'object',
      properties: {
        device: { type: 'string', description: 'Optional paired device id (defaults to online PC)' },
        cmd: { type: 'string', description: 'Command string to execute' },
        cwd: { type: 'string', description: 'Optional working directory on the PC' },
        timeout: { type: 'integer', description: 'Optional timeout in milliseconds' },
      },
      required: ['cmd'],
    },
  },
  {
    name: 'pc_read_file',
    description: 'Read a text file from a paired PC node.',
    inputSchema: {
      type: 'object',
      properties: {
        device: { type: 'string' },
        path: { type: 'string' },
        start_line: { type: 'integer' },
        end_line: { type: 'integer' },
      },
      required: ['path'],
    },
  },
  {
    name: 'pc_write_file',
    description: 'Write a text file on a paired PC node (node backs up previous version automatically).',
    inputSchema: {
      type: 'object',
      properties: {
        device: { type: 'string' },
        path: { type: 'string' },
        content: { type: 'string' },
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'pc_list_dir',
    description: 'List files and folders inside a directory on a paired PC node.',
    inputSchema: {
      type: 'object',
      properties: {
        device: { type: 'string' },
        path: { type: 'string' },
      },
      required: ['path'],
    },
  },
  {
    name: 'pc_open_blender',
    description: 'Launch Blender GUI on the Windows PC so its MCP add-on server (19191) starts.',
    inputSchema: {
      type: 'object',
      properties: {
        device: { type: 'string' },
        blenderExe: { type: 'string' },
      },
    },
  },
];

const CADQUERY_TOOLS = [
  {
    name: 'cad_list',
    description: 'List CadQuery parts on the paired Windows PC.',
    inputSchema: {
      type: 'object',
      properties: {
        device: { type: 'string' },
        dir: { type: 'string' },
      },
    },
  },
  {
    name: 'cad_write_part',
    description: 'Write or update a CadQuery part Python script under <cadDir>\\parts\\<name>.py on Windows PC.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Part name (letters, digits, _ or -)' },
        code: { type: 'string', description: 'Python CadQuery source code' },
        device: { type: 'string' },
        dir: { type: 'string' },
      },
      required: ['name', 'code'],
    },
  },
  {
    name: 'cad_build',
    description: 'Build a CadQuery part on Windows PC via cadtool.py, producing STL/STEP/preview PNG.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Part name (letters, digits, _ or -)' },
        params: { type: 'object', description: 'Optional key/value parameter overrides' },
        noPreview: { type: 'boolean' },
        device: { type: 'string' },
        dir: { type: 'string' },
      },
      required: ['name'],
    },
  },
];

export function createDeviceMcpHandler({ nodeHub, cadConfig = {} } = {}) {
  const cad = { ...DEFAULT_CAD_CONFIG, ...cadConfig };

  return async function handleDeviceMcp(req, res, urlObj) {
    const profile = normalizeProfile(urlObj);

    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      return sendJson(res, err.status || 400, jsonRpcError(null, err.status ? -32600 : -32700, err.message));
    }

    const { id = null, method, params = {} } = body;

    if (method === 'initialize') {
      return sendJson(
        res,
        200,
        jsonRpcResult(id, {
          protocolVersion: '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: `neon-devices-${profile}`, version: '1.0.0' },
        })
      );
    }

    if (method === 'notifications/initialized' || method === 'ping') {
      return sendJson(res, 200, jsonRpcResult(id, {}));
    }

    if (method === 'tools/list') {
      const tools =
        profile === 'pc_node'
          ? PC_NODE_TOOLS
          : profile === 'cadquery'
            ? CADQUERY_TOOLS
            : [...PC_NODE_TOOLS, ...CADQUERY_TOOLS];
      return sendJson(res, 200, jsonRpcResult(id, { tools }));
    }

    if (method === 'tools/call') {
      const name = params.name;
      const args = params.arguments || {};

      try {
        let data;
        if (name === 'pc_list_devices') {
          data = getDevices(nodeHub).map((d) => ({
            id: d.id,
            hostname: d.hostname,
            platform: d.platform,
            online: isDeviceOnline(nodeHub, d),
            presence: d.presence || null,
          }));
        } else if (name === 'pc_run') {
          const dev = resolveDevice(nodeHub, cad, args.device);
          data = await nodeHub.call(dev, 'run', {
            cmd: args.cmd,
            ...(args.cwd ? { cwd: args.cwd } : {}),
            ...(args.timeout ? { timeout: args.timeout } : {}),
          });
        } else if (name === 'pc_read_file') {
          const dev = resolveDevice(nodeHub, cad, args.device);
          data = await nodeHub.call(dev, 'read_file', {
            path: args.path,
            ...(args.start_line ? { start_line: args.start_line } : {}),
            ...(args.end_line ? { end_line: args.end_line } : {}),
          });
        } else if (name === 'pc_write_file') {
          const dev = resolveDevice(nodeHub, cad, args.device);
          data = await nodeHub.call(dev, 'write_file', { path: args.path, content: args.content });
        } else if (name === 'pc_list_dir') {
          const dev = resolveDevice(nodeHub, cad, args.device);
          data = await nodeHub.call(dev, 'list_dir', { path: args.path });
        } else if (name === 'pc_open_blender') {
          const dev = resolveDevice(nodeHub, cad, args.device);
          const exe = escapePowerShellSingleQuoted(safePowerShellPath(args.blenderExe || DEFAULT_BLENDER_EXE));
          data = await nodeHub.call(dev, 'run', { cmd: `Start-Process '${exe}'` });
        } else if (name === 'cad_list') {
          const dev = resolveDevice(nodeHub, cad, args.device);
          const cadDir = escapePowerShellSingleQuoted(safePowerShellPath(args.dir || cad.dir));
          data = await nodeHub.call(dev, 'run', {
            cmd: `& '${cadDir}\\.venv\\Scripts\\python.exe' '${cadDir}\\cadtool.py' list`,
          });
        } else if (name === 'cad_write_part') {
          if (!/^[a-zA-Z0-9_-]+$/.test(String(args.name || ''))) {
            throw new Error('Part name must match /^[a-zA-Z0-9_-]+$/');
          }
          const dev = resolveDevice(nodeHub, cad, args.device);
          const cadDir = safePowerShellPath(args.dir || cad.dir);
          data = await nodeHub.call(dev, 'write_file', {
            path: `${cadDir}\\parts\\${args.name}.py`,
            content: String(args.code || ''),
          });
        } else if (name === 'cad_build') {
          if (!/^[a-zA-Z0-9_-]+$/.test(String(args.name || ''))) {
            throw new Error('Part name must match /^[a-zA-Z0-9_-]+$/');
          }
          const dev = resolveDevice(nodeHub, cad, args.device);
          const cadDir = escapePowerShellSingleQuoted(safePowerShellPath(args.dir || cad.dir));
          const extra = [];
          if (args.params && typeof args.params === 'object') {
            for (const [k, v] of Object.entries(args.params)) {
              const sk = safeParamKey(k);
              if (!sk) throw new Error(`Invalid parameter key: ${k}`);
              const sv = escapePowerShellSingleQuoted(safeParamValue(v));
              extra.push(`--set '${sk}=${sv}'`);
            }
          }
          if (args.noPreview) extra.push('--no-preview');
          const cmd = `& '${cadDir}\\.venv\\Scripts\\python.exe' '${cadDir}\\cadtool.py' build ${args.name} ${extra.join(' ')}`.trim();
          data = await nodeHub.call(dev, 'run', { cmd, timeout: 120000 }, { timeoutMs: 125000 });
        } else {
          return sendJson(res, 200, jsonRpcError(id, -32601, `Unknown tool: ${name}`));
        }

        const text = typeof data === 'string' ? data : JSON.stringify(data, null, 2);
        return sendJson(res, 200, jsonRpcResult(id, { content: [{ type: 'text', text }] }));
      } catch (err) {
        return sendJson(
          res,
          200,
          jsonRpcResult(id, { isError: true, content: [{ type: 'text', text: `Device MCP error: ${err.message}` }] })
        );
      }
    }

    return sendJson(res, 200, jsonRpcError(id, -32601, `Unknown method: ${method}`));
  };
}
