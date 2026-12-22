// Let the interactive composer run over the test process's ordinary pipes.
Object.assign(process.stdin, { isTTY: true, setRawMode() {} });
Object.assign(process.stdout, { isTTY: true, rows: 28, columns: 100 });
