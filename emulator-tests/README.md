# Security rules tests

`rules.test.js` runs `firestore.rules` and `storage.rules` in the Firebase
emulators. CI runs it on every pull request and before the backend deploy.

```bash
npm ci --prefix emulator-tests
npm run test:rules          # from the repo root (needs Java 21)
```

Behind an HTTP proxy (`HTTP_PROXY` / `HTTPS_PROXY` set), unset those for the
run: the Storage emulator otherwise sends its Firestore lookups (the role
checks in `storage.rules`) through the proxy and every one of them fails.
