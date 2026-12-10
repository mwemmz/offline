// Copy the QR libraries into public/ so the app works with no network.
import { copyFileSync } from 'node:fs';

copyFileSync('node_modules/qrcode-generator/dist/qrcode.js', 'public/vendor/qrcode.js');
copyFileSync('node_modules/jsqr/dist/jsQR.js', 'public/vendor/jsqr.js');
