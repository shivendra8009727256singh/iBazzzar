// Startup file for cPanel "Setup Node.js App" (Phusion Passenger), API app.
// Passenger loads the startup file with require(). The API (src/server.js) is an ES module that uses top-level await,
// which require() can't load, so this file imports it instead. Passenger hands the server its port.
import('./src/server.js').catch((error) => {
  console.error(error);
  process.exit(1);
});
