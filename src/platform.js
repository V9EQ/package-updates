// SPDX-License-Identifier: GPL-2.0-or-later
import GLib from 'gi://GLib';

const BACKENDS = {arch: 'arch', ubuntu: 'apt', debian: 'apt', fedora: 'dnf'};
const ATOMIC_VARIANTS = ['silverblue', 'kinoite', 'coreos', 'sericea', 'onyx'];

export function hasFlatpak() {
    return Boolean(GLib.find_program_in_path('flatpak'));
}

export function detectSystem(getInfo = GLib.get_os_info,
    ostreeBooted = GLib.file_test('/run/ostree-booted', GLib.FileTest.EXISTS)) {
    if (ostreeBooted || ATOMIC_VARIANTS.includes(getInfo('VARIANT_ID')))
        return {backendId: null, reason: 'Image-based systems are not supported.'};

    // GLib handles os-release quoting and /etc vs /usr/lib precedence.
    const candidates = [getInfo('ID'), ...(getInfo('ID_LIKE') ?? '').split(/\s+/)];
    const id = candidates.find(candidate => Object.hasOwn(BACKENDS, candidate));
    if (id)
        return {backendId: BACKENDS[id], reason: null};
    const name = getInfo('PRETTY_NAME') || getInfo('NAME') || 'Linux';
    return {backendId: null, reason: `Unsupported distribution: ${name}`};
}
