// SPDX-License-Identifier: GPL-2.0-or-later
import {CommandRunner} from './command.js';
import {detectSystem, hasFlatpak} from './platform.js';
import {AptBackend} from './backends/apt.js';
import {ArchBackend} from './backends/arch.js';
import {AurService} from './backends/aur.js';
import {DnfBackend} from './backends/dnf.js';
import {FlatpakService} from './backends/flatpak.js';

const BACKENDS = {apt: AptBackend, arch: ArchBackend, dnf: DnfBackend};

export class PackageSources {
    constructor() {
        const {backendId, reason} = detectSystem();
        const Backend = BACKENDS[backendId];
        this._runner = new CommandRunner();
        this.native = Backend ? new Backend(this._runner) : null;
        this.aur = backendId === 'arch' ? new AurService() : null;
        this.flatpak = hasFlatpak() ? new FlatpakService() : null;
        this.reason = reason;
    }

    destroy() {
        this.aur?.destroy();
        this.flatpak?.destroy();
        this._runner.destroy();
    }
}
