import axios from "axios";
import { Box, Button, Dialog, TextField, Typography } from "@mui/material";
import { PasswordConfirmField } from "@easy-messe/shared-ui";
import { useFormik } from "formik";
import { useEffect, useState } from "react";
import { IntlShape, useIntl } from "react-intl";
import { toast } from "react-toastify";
import * as yup from 'yup';
import api from "../../lib/api";

interface WithdrawDialogProps {
    isOpen: boolean;
    handleClose: () => void;
    onWithdrawn: () => void;
}

// The withdrawal endpoint returns a stable i18n key as `message` for
// withdrawal-specific failures (see payment.service.ts's withdrawMoney/
// createOrRetreiveRecipient), whitelisted so an unexpected backend message
// never renders as a raw, untranslated key string. verifyCurrentPassword
// (shared with the admin ledger-correction re-auth flow) instead throws a
// literal, already-user-facing sentence, so it's passed through as-is
// rather than looked up as a key.
const WITHDRAWAL_ERROR_KEYS = new Set([
    'withdrawalNoPayoutNumber',
    'withdrawalRecipientFailed',
    'withdrawalBlocked',
    'withdrawalInsufficientBalance',
    'withdrawalNotAccepted',
    'withdrawalFailed',
    'withdrawalBelowMinimum',
    'withdrawalAboveMaximum',
]);

/** GET /payment/withdraw/quote: what a withdrawal sends. The platform
 * pays the mobile-money cash-out fee on top, so the parish keeps the full
 * amount after cashing out. */
interface WithdrawalQuote {
    amount: number;
    send: number | null;
    cashoutFee: number | null;
    operator: 'MTN' | 'ORANGE' | null;
    minWithdrawal: number;
    maxWithdrawal: number | null;
    problem: 'withdrawalBlocked' | 'withdrawalBelowMinimum' | 'withdrawalAboveMaximum' | null;
}

const INCORRECT_PASSWORD_MESSAGE = 'Incorrect password.';

function getWithdrawErrorMessage(error: unknown, formatMessage: IntlShape['formatMessage']): string {
    if (axios.isAxiosError(error)) {
        const message = (error.response?.data as { message?: string } | undefined)?.message;
        if (message === INCORRECT_PASSWORD_MESSAGE) return message;
        if (message && WITHDRAWAL_ERROR_KEYS.has(message)) {
            return formatMessage({ id: message });
        }
    }
    return formatMessage({ id: 'genericErrorMsg' });
}

export default function WithdrawDialog({ isOpen, handleClose, onWithdrawn }: WithdrawDialogProps) {
    const { formatMessage, formatNumber } = useIntl()
    const [quote, setQuote] = useState<WithdrawalQuote | null>(null)

    const { handleChange, handleSubmit, errors, touched, values, isSubmitting, resetForm } = useFormik({
        initialValues: { amount: '', password: '' },
        validationSchema: yup.object().shape({
            amount: yup.number().integer(formatMessage({ id: 'numberChecked' })).min(1, formatMessage({ id: 'numberChecked' })).required(formatMessage({ id: 'numberChecked' })),
            password: yup.string().required(formatMessage({ id: 'passwordWarningMsg' })),
        }),
        onSubmit: async (formValues) => {
            try {
                await api.post('/payment/withdraw', {
                    amount: Number(formValues.amount),
                    password: formValues.password,
                });
                toast.success(formatMessage({ id: 'saved' }));
                resetForm();
                onWithdrawn();
                handleClose();
            } catch (error) {
                toast.error(getWithdrawErrorMessage(error, formatMessage));
            }
        },
    });

    // Re-quoted shortly after the amount stops changing; a reply for an
    // amount that has since changed is dropped.
    useEffect(() => {
        setQuote(null)
        const amount = Number(values.amount)
        if (!isOpen || !Number.isInteger(amount) || amount < 1) return
        let stale = false
        const timer = setTimeout(() => {
            api.get('/payment/withdraw/quote', { params: { amount } })
                .then(({ data }) => { if (!stale) setQuote(data) })
                .catch(() => undefined)
        }, 400)
        return () => { stale = true; clearTimeout(timer) }
    }, [values.amount, isOpen])

    const xaf = (amount: number) => formatNumber(amount, { style: 'currency', currency: 'xaf', maximumFractionDigits: 0 })
    const quoteText = !quote ? null
        : quote.problem === 'withdrawalBlocked'
            ? formatMessage({ id: 'withdrawalBlocked' })
        : quote.problem === 'withdrawalBelowMinimum'
            ? formatMessage({ id: 'withdrawalMinimumHint' }, { min: xaf(quote.minWithdrawal) })
            : quote.problem === 'withdrawalAboveMaximum'
                ? formatMessage({ id: 'withdrawalMaximumHint' }, { max: xaf(quote.maxWithdrawal as number) })
                : formatMessage({ id: 'withdrawalQuote' }, {
                    amount: xaf(quote.amount),
                    send: xaf(quote.send as number),
                    fee: xaf(quote.cashoutFee as number),
                    operator: quote.operator === 'MTN' ? 'MTN MoMo' : 'Orange Money',
                })

    if (!isOpen) return null

    return (
        <Dialog
            open={isOpen}
            onClose={() => { resetForm(); handleClose(); }}
            sx={{ '& .MuiPaper-root': { borderRadius: '15px', maxWidth: 'fit-content' } }}
        >
            <Box sx={{ padding: '48px 60px', minWidth: '440px', display: 'grid', rowGap: 2 }} component="form" onSubmit={handleSubmit}>
                <Typography variant="h2" textAlign="center">{formatMessage({ id: 'withdrawal' })}</Typography>
                <TextField
                    name="amount" type="number" size="small"
                    placeholder={formatMessage({ id: 'amount' })}
                    value={values.amount} onChange={handleChange}
                    error={!!(errors.amount && touched.amount)}
                    helperText={touched.amount && errors.amount}
                />
                {quoteText && (
                    <Typography
                        variant="body2"
                        sx={{ maxWidth: '440px', color: quote?.problem ? 'var(--error)' : 'var(--body)' }}
                    >
                        {quoteText}
                    </Typography>
                )}
                <PasswordConfirmField
                    value={values.password} onChange={handleChange}
                    error={errors.password} touched={touched.password}
                    helpTextId="withdrawalPasswordHelp"
                />
                <Box sx={{ display: 'grid', gridTemplateColumns: '1fr 1fr', columnGap: '20px', marginTop: '10px' }}>
                    <Button variant="outlined" type="button" onClick={() => { resetForm(); handleClose(); }}>{formatMessage({ id: 'cancel' })}</Button>
                    <Button variant="contained" type="submit" disabled={isSubmitting || !!quote?.problem}>
                        {formatMessage({ id: isSubmitting ? 'processing' : 'withdrawal' })}
                    </Button>
                </Box>
            </Box>
        </Dialog>
    );
}
