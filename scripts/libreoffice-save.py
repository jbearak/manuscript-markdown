#!/usr/bin/env python3
"""Opens each .docx in a folder in LibreOffice and saves it, with no edits.

    python3 scripts/libreoffice-save.py folder

Between `bun scripts/round-trip.ts --to folder` and `--from folder`, it shows
what a paper that went to someone with LibreOffice comes back as. It needs
soffice on the PATH and its Python bindings (python3-uno in Debian). Each file
is saved beside itself first, as LibreOffice writes links from the folder. One
it can't open or save is renamed to end in .failed, so that no one takes it for
one it saved.
"""
import os
import subprocess
import sys
import tempfile
import time

import uno
from com.sun.star.beans import PropertyValue


def setting(name, value):
    return PropertyValue(name, 0, value, 0)


def connect(pipe):
    context = uno.getComponentContext()
    resolver = context.ServiceManager.createInstanceWithContext("com.sun.star.bridge.UnoUrlResolver", context)
    for _ in range(120):
        try:
            remote = resolver.resolve(f"uno:pipe,name={pipe};urp;StarOffice.ComponentContext")
            return remote.ServiceManager.createInstanceWithContext("com.sun.star.frame.Desktop", remote)
        except Exception:
            time.sleep(0.25)
    raise SystemExit("LibreOffice didn't start.")


def save(desktop, path, to):
    document = desktop.loadComponentFromURL(uno.systemPathToFileUrl(path), "_blank", 0, (setting("Hidden", True), setting("UpdateDocMode", 0)))
    # As one with a comment in a note, which LibreOffice can't open
    if document is None:
        raise ValueError(path)
    try:
        document.storeToURL(uno.systemPathToFileUrl(to), (setting("FilterName", "MS Word 2007 XML"),))
    finally:
        document.close(True)


def main(folder):
    folder = os.path.abspath(folder)
    names = sorted(name for name in os.listdir(folder) if name.endswith(".docx") and not name.startswith("saving-"))
    pipe, failed = f"manuscript{os.getpid()}", []
    with tempfile.TemporaryDirectory() as profile:
        office = subprocess.Popen(["soffice", f"-env:UserInstallation={uno.systemPathToFileUrl(profile)}", "--headless", "--norestore", f"--accept=pipe,name={pipe};urp;"])
        desktop = None
        try:
            desktop = connect(pipe)
            for name in names:
                path, saving = os.path.join(folder, name), os.path.join(folder, "saving-" + name)
                try:
                    save(desktop, path, saving)
                    os.replace(saving, path)
                except Exception:
                    failed.append(name)
                    os.replace(path, path + ".failed")
                    if os.path.exists(saving):
                        os.remove(saving)
        finally:
            # Which is gone already where it crashed, and None where it never started
            try:
                desktop.terminate()
            except Exception:
                office.terminate()
            try:
                office.wait(30)
            except subprocess.TimeoutExpired:
                office.kill()
                office.wait()
    print(f"Saved {len(names) - len(failed)} of {len(names)} files." + (" LibreOffice couldn't open or save " + ", ".join(failed) + "." if failed else ""))
    return 1 if failed else 0


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    sys.exit(main(sys.argv[1]))
