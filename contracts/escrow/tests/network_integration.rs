//! Integration tests exercising the escrow contract end-to-end through its
//! generated client against a local network (issue #1524).
//!
//! Each test drives the real `EscrowContractClient` through the contract's
//! public entrypoints: `deposit` → `release` / `refund`, and observes the
//! resulting `EscrowStatus` via `get_deposit`. The "local network" here is the
//! soroban test environment ([`EscrowTest::registered`]), which mirrors the
//! semantics of a local Soroban network without requiring a live rpc node.

use escrow::test_utils::EscrowTest;
use escrow::EscrowStatus;
use stellar_spend_shared::errors::ContractError;

// ── Deposit → release ───────────────────────────────────────────────────────

#[test]
fn integration_deposit_then_release_marks_escrow_resolved() {
    let t = EscrowTest::setup();
    let client = t.client();

    let id = client.deposit(&t.depositor, &500, &t.bridge, &0);

    // Freshly deposited escrow is pending until released.
    assert_eq!(client.get_deposit(&id).status, EscrowStatus::Pending);

    // Settlement authority (admin) releases the escrow.
    client.release(&id, &t.admin);
    assert_eq!(client.get_deposit(&id).status, EscrowStatus::Resolved);
}

// ── Deposit → refund ────────────────────────────────────────────────────────

#[test]
fn integration_deposit_then_refund_returns_escrow_cancelled() {
    let t = EscrowTest::setup();
    let client = t.client();

    let id = client.deposit(&t.depositor, &250, &t.bridge, &0);
    assert_eq!(client.get_deposit(&id).status, EscrowStatus::Pending);

    // Refunds are only allowed once the timeout ledger has passed.
    t.advance_past_timeout();
    client.refund(&id);
    assert_eq!(client.get_deposit(&id).status, EscrowStatus::Cancelled);
}

// ── Settled escrows reject double settlement ────────────────────────────────

#[test]
fn integration_released_escrow_cannot_be_refunded() {
    let t = EscrowTest::setup();
    let client = t.client();

    let id = client.deposit(&t.depositor, &100, &t.bridge, &0);
    client.release(&id, &t.admin);
    assert_eq!(client.get_deposit(&id).status, EscrowStatus::Resolved);

    // Refund after release is rejected (AlreadyProcessed).
    assert_eq!(
        client.try_refund(&id),
        Err(Ok(ContractError::AlreadyProcessed))
    );
}
