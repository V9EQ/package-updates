// SPDX-License-Identifier: GPL-2.0-or-later
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

// Keep callback-to-Promise adapters local; do not modify shared GI prototypes.
export function callAsync(object, method, ...args) {
    return new Promise((resolve, reject) => {
        object[`${method}_async`](...args, (_source, result) => {
            try {
                resolve(object[`${method}_finish`](result));
            } catch (error) {
                reject(error);
            }
        });
    });
}

export function byteLimit(maxBytes, message) {
    return length => {
        maxBytes -= length;
        if (maxBytes < 0)
            throw new Error(message);
    };
}

export async function readText(stream, cancellable, onBytes) {
    const chunks = [];
    let size = 0;
    while (true) {
        const bytes = await callAsync(stream, 'read_bytes', 65536, GLib.PRIORITY_DEFAULT, cancellable);
        const data = bytes.get_data();
        if (!data?.length)
            break;
        onBytes(data.length);
        chunks.push(data);
        size += data.length;
    }
    // Decode once: a UTF-8 character can span reads.
    const buffer = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
        buffer.set(chunk, offset);
        offset += chunk.length;
    }
    return new TextDecoder('utf-8', {fatal: true}).decode(buffer);
}

export const closeStream = stream => callAsync(stream, 'close', GLib.PRIORITY_DEFAULT, null);

export async function runCommand(argv, {env = {}, cancellable = null} = {}) {
    cancellable?.set_error_if_cancelled();
    const program = GLib.find_program_in_path(argv[0]);
    const timeout = GLib.find_program_in_path('timeout');
    if (!program || !timeout)
        throw new Error(`Required command not found: ${!program ? argv[0] : 'timeout (GNU coreutils)'}`);

    const launcher = new Gio.SubprocessLauncher({
        flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE,
    });
    let process;
    try {
        for (const [key, value] of Object.entries({LC_ALL: 'C', G_MESSAGES_DEBUG: '', ...env}))
            launcher.setenv(key, value, true);
        process = launcher.spawnv([timeout, '--kill-after=5s', '120s', program, ...argv.slice(1)]);
    } finally {
        launcher.close();
    }

    const pipes = [process.get_stdout_pipe(), process.get_stderr_pipe()];
    const io = new Gio.Cancellable();
    let failure, exited;
    let timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 125, () => {
        timer = 0;
        stop(new Error(`${argv[0]} timed out.`));
        return GLib.SOURCE_REMOVE;
    });
    const stop = error => {
        if (failure)
            return;
        failure = error;
        if (timer)
            GLib.Source.remove(timer);
        timer = 0;
        // GNU timeout forwards TERM to the process group and then applies its grace period.
        try {
            if (!exited)
                process.send_signal(15);
        } catch (error) {
            console.warn(`Package Updates: could not terminate ${argv[0]}: ${error.message}`);
        }
        io.cancel();
    };
    const cancelId = cancellable?.connect(() => stop(new Error('Command cancelled.')));
    const limit = byteLimit(8 * 1024 * 1024, `${argv[0]} output exceeded 8 MiB.`);
    try {
        // Never cancel the wait: only finish once the subprocess has exited.
        const wait = callAsync(process, 'wait', null).then(() => { exited = true; }, stop);
        const [stdout, stderr] = await Promise.all([
            ...pipes.map(pipe => readText(pipe, io, limit).catch(stop)), wait,
        ]);
        if (failure)
            throw failure;
        if (!process.get_if_exited())
            throw new Error(`${argv[0]} was interrupted.`);
        const status = process.get_exit_status();
        if (status === 124 || status === 137)
            throw new Error(`${argv[0]} timed out.`);
        return {stdout, stderr, status};
    } finally {
        if (cancelId)
            cancellable.disconnect(cancelId);
        if (timer)
            GLib.Source.remove(timer);
        await Promise.allSettled(pipes.map(closeStream));
    }
}
