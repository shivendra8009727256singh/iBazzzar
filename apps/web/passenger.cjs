// Startup file for cPanel "Setup Node.js App" (Phusion Passenger), website app.
// Runs the Next.js production server from the build in .next (run `npm run build` first). Passenger gives the port in
// PORT; without Passenger it falls back to 3000.
const { createServer } = require('node:http');
const next = require('next');

const app = next({ dev: false, dir: __dirname });
const handle = app.getRequestHandler();

app.prepare()
  .then(() => {
    const port = Number(process.env.PORT) || 3000;
    createServer((req, res) => handle(req, res)).listen(port, () => console.log(`IBazzzar website ready on port ${port}`));
  })
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
