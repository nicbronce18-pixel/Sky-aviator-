import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canReconcileDeposit,
  maskAccountNumber,
  maskPhoneNumber,
  parseIncomingSmsTransaction,
  validateDepositAgainstSms,
} from './smsTransactionLogic.ts';

const TEST_CONFIG = {
  receivingAccountNumber: '028301000031860',
  forwarderPhone: '8328994428',
};

test('parseIncomingSmsTransaction extracts INR amount, 12-digit UTR, and matches masked account', () => {
  const res = parseIncomingSmsTransaction(
    {
      senderPhone: '+91 8328994428',
      message:
        'Rs. 500.00 credited to A/c XX1860 on 19-12-2026 via UPI. UPI Ref No: 412345678901. Avl Bal INR 12,400.00.',
    },
    TEST_CONFIG
  );

  assert.equal(res.isValidCredit, true);
  assert.equal(res.direction, 'credit');
  assert.equal(res.amount, 500);
  assert.equal(res.utr, '412345678901');
  assert.equal(res.accountMatches, true);
  assert.equal(res.senderMatches, true);
  assert.equal(res.rejectionReason, null);
});

test('parseIncomingSmsTransaction supports comma-formatted INR amounts and full account number', () => {
  const res = parseIncomingSmsTransaction(
    {
      senderPhone: '8328994428',
      message:
        'INR 2,500.50 received in Account 028301000031860 by IMPS UTR 987654321098.',
    },
    TEST_CONFIG
  );

  assert.equal(res.isValidCredit, true);
  assert.equal(res.amount, 2500.5);
  assert.equal(res.utr, '987654321098');
  assert.equal(res.accountMatches, true);
});

test('parseIncomingSmsTransaction rejects OTPs, debits, wrong account, and unauthorized sender phone', () => {
  const otp = parseIncomingSmsTransaction(
    {
      senderPhone: '8328994428',
      message: 'Your OTP for login is 482910. Do not share this code with anyone.',
    },
    TEST_CONFIG
  );
  assert.equal(otp.isValidCredit, false);

  const debit = parseIncomingSmsTransaction(
    {
      senderPhone: '8328994428',
      message: 'Rs 1000 debited from A/c XX1860 via UPI Ref 412345678901.',
    },
    TEST_CONFIG
  );
  assert.equal(debit.isValidCredit, false);

  const wrongAcct = parseIncomingSmsTransaction(
    {
      senderPhone: '8328994428',
      message: 'Rs 500 credited to A/c XX9999 via UPI Ref 412345678901.',
    },
    TEST_CONFIG
  );
  assert.equal(wrongAcct.isValidCredit, false);

  const wrongPhone = parseIncomingSmsTransaction(
    {
      senderPhone: '9999911111',
      message: 'Rs 500 credited to A/c XX1860 via UPI Ref 412345678901.',
    },
    TEST_CONFIG
  );
  assert.equal(wrongPhone.isValidCredit, false);
});

test('canReconcileDeposit requires exact UTR, exact amount, unmatched SMS, and pending deposit', () => {
  const sms = { utr: '412345678901', amount: 500, status: 'unmatched' as const };
  assert.equal(canReconcileDeposit(sms, { utr: '412345678901', amount: 500, status: 'pending' }), true);
  assert.equal(canReconcileDeposit(sms, { utr: '412345678901', amount: 501, status: 'pending' }), false);
  assert.equal(canReconcileDeposit(sms, { utr: '412345678902', amount: 500, status: 'pending' }), false);
  assert.equal(canReconcileDeposit(sms, { utr: '412345678901', amount: 500, status: 'approved' }), false);
  assert.equal(
    canReconcileDeposit({ ...sms, status: 'matched' }, { utr: '412345678901', amount: 500, status: 'pending' }),
    false
  );
});

test('validateDepositAgainstSms returns approved on exact match and detailed rejection reasons on mismatch', () => {
  const sms = { utr: '412345678901', amount: 500, status: 'unmatched' as const };

  const ok = validateDepositAgainstSms({ utr: '412345678901', amount: 500, status: 'pending' }, sms);
  assert.equal(ok.matched, true);
  assert.equal(ok.status, 'approved');
  assert.equal(ok.mismatchCode, null);
  assert.equal(ok.reason, null);

  const missing = validateDepositAgainstSms({ utr: '412345678901', amount: 500, status: 'pending' }, null);
  assert.equal(missing.matched, false);
  assert.equal(missing.status, 'rejected');
  assert.equal(missing.mismatchCode, 'UTR_NOT_FOUND');
  assert.match(missing.reason || '', /412345678901/);

  const wrongAmt = validateDepositAgainstSms({ utr: '412345678901', amount: 750, status: 'pending' }, sms);
  assert.equal(wrongAmt.matched, false);
  assert.equal(wrongAmt.status, 'rejected');
  assert.equal(wrongAmt.mismatchCode, 'AMOUNT_MISMATCH');
  assert.match(wrongAmt.reason || '', /750\.00/);
  assert.match(wrongAmt.reason || '', /500\.00/);

  const wrongUtr = validateDepositAgainstSms({ utr: '999999999999', amount: 500, status: 'pending' }, sms);
  assert.equal(wrongUtr.matched, false);
  assert.equal(wrongUtr.status, 'rejected');
  assert.equal(wrongUtr.mismatchCode, 'UTR_MISMATCH');
  assert.match(wrongUtr.reason || '', /999999999999/);

  const used = validateDepositAgainstSms(
    { utr: '412345678901', amount: 500, status: 'pending' },
    { ...sms, status: 'matched' }
  );
  assert.equal(used.matched, false);
  assert.equal(used.mismatchCode, 'SMS_ALREADY_USED');

  const alreadyApproved = validateDepositAgainstSms(
    { utr: '412345678901', amount: 500, status: 'approved' },
    sms
  );
  assert.equal(alreadyApproved.matched, false);
  assert.equal(alreadyApproved.mismatchCode, 'INVALID_STATUS');
});

test('masking helpers hide leading digits cleanly', () => {
  assert.equal(maskAccountNumber('028301000031860'), '••••••••1860');
  assert.equal(maskPhoneNumber('+918328994428'), '••••••4428');
});
