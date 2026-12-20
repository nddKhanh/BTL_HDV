package com.retail.order;

import jakarta.ws.rs.ServiceUnavailableException;

class BadGatewayException extends ServiceUnavailableException {
    final int upstreamStatus;

    BadGatewayException(String message, int upstreamStatus) {
        super(message);
        this.upstreamStatus = upstreamStatus;
    }
}
