-- Share-link purchases: the discount is fixed at order creation; rewards are issued only after payment and completion.
ALTER TABLE orders
    ADD COLUMN referral_inviter_id BIGINT,
    ADD COLUMN referral_discount DECIMAL(18,2) NOT NULL DEFAULT 0,
    ADD COLUMN paid_at TIMESTAMP;

CREATE INDEX idx_orders_referral_inviter ON orders (referral_inviter_id) WHERE referral_inviter_id IS NOT NULL;

CREATE TABLE referral_order_reward (
    order_no VARCHAR(64) NOT NULL PRIMARY KEY,
    inviter_id BIGINT NOT NULL,
    invitee_id BIGINT NOT NULL,
    paid_product_amount DECIMAL(18,2) NOT NULL,
    earned_points INTEGER NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_referral_order_reward_inviter ON referral_order_reward (inviter_id, created_at DESC);
