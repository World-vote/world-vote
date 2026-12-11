
CREATE TABLE public.votes (
    id UUID PRIMARY KEY,
    choice TEXT NOT NULL CHECK (choice IN ('male', 'female')),
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'completed')),
    order_id TEXT UNIQUE,
    paypal_payer_id TEXT UNIQUE,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE public.votes ENABLE ROW LEVEL SECURITY;
