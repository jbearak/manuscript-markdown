#!/usr/bin/env python3
"""Opens each .docx in a folder in LibreOffice and saves it, with no edits.

    python3 scripts/libreoffice-save.py folder

Between `bun scripts/round-trip.ts --to folder` and `--from folder`, it shows
what a paper that went to someone with LibreOffice comes back as. It needs
soffice on the PATH and its Python bindings (python3-uno in Debian). Each file
is saved beside itself first, as LibreOffice writes links from the folder.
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


def main(folder):
    folder = os.path.abspath(folder)
    names = sorted(name for name in os.listdir(folder) if name.endswith(".docx") and not name.startswith("saving-"))
    pipe, failed = f"manuscript{os.getpid()}", []
    with tempfile.TemporaryDirectory() as profile:
        office = subprocess.Popen(["soffice", f"-env:UserInstallation={uno.systemPathToFileUrl(profile)}", "--headless", "--norestore", f"--accept=pipe,name={pipe};urp;"])
        desktop = connect(pipe)
        for name in names:
            path, saving = os.path.join(folder, name), os.path.join(folder, "saving-" + name)
            document = desktop.loadComponentFromURL(uno.systemPathToFileUrl(path), "_blank", 0, (setting("Hidden", True), setting("UpdateDocMode", 0)))
            # As one with a comment in a note, which LibreOffice can't open
            if document is None:
                failed.append(name)
                continue
            document.storeToURL(uno.systemPathToFileUrl(saving), (setting("FilterName", "MS Word 2007 XML"),))
            document.close(True)
            os.replace(saving, path)
        try:
            desktop.terminate()
        except Exception:
            pass
        office.wait(30)
    print(f"Saved {len(names) - len(failed)} of {len(names)} files." + (" LibreOffice couldn't open " + ", ".join(failed) + "." if failed else ""))
    return 1 if failed else 0


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    sys.exit(main(sys.argv[1]))
