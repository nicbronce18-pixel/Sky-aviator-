# Security Specification & Invariants

## Data Invariants
1. A user wallet document (`/users/{userId}`) can only be read or mutated by its verified owner (`request.auth.uid == userId && request.auth.token.email_verified == true`), with `uid` immutable after creation.
2. User PII (`email`) is strictly isolated under `/users/{userId}/private/{profileId}` and inaccessible to any other user.
3. Saved payment methods (`/users/{userId}/paymentMethods/{methodId}`) belong exclusively to `userId` and validate allowed payout rails (`bank_ach`, `crypto_usdc`, `card_direct`, `paypal`).
4. Withdrawal requests (`/users/{userId}/withdrawals/{withdrawalId}`) must verify that the referenced `methodId` exists under `/users/{userId}/paymentMethods/{methodId}`, enforce positive amounts (`amount >= 10 && amount <= 50000`), verify `netAmount == amount - fee`, and lock updates once `status` reaches terminal state (`completed` or `cancelled`).
5. Settled bet records (`/users/{userId}/bets/{betId}`) are immutable once created and bound to `request.auth.uid` and `request.time`.

## Adversarial Test Cases ("Dirty Dozen")
1. Unauthenticated read/write to `/users/userA`.
2. Unverified email (`email_verified: false`) attempt to create `/users/userA`.
3. Identity spoofing: `userB` attempting to write `/users/userA` or create a withdrawal with `userId: "userA"`.
4. Shadow field injection: creating `/users/userA` with extra field `isAdmin: true`.
5. Oversized ID poisoning: document ID > 128 chars or containing `../` or `$`.
6. Timestamp forging: creating a withdrawal with backdated `createdAt`.
7. Negative balance or negative withdrawal amount (`amount: -500`).
8. Orphaned withdrawal: referencing a non-existent `methodId`.
9. Terminal state bypass: updating a `completed` withdrawal back to `pending_review`.
10. Modifying immutable `uid` or `referenceCode` on update.
11. Unbounded string injection (`displayName` > 80 chars, `destinationMasked` > 80 chars).
12. Blanket list query scraping across `/users` without `userId` ownership check.
