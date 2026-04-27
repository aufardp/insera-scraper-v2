#!/bin/bash

# OSS Scraper Auto-Start Script
# This script runs the scraper with auto-restart on crash

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR"

LOG_FILE="$SCRIPT_DIR/scraper.log"
PID_FILE="$SCRIPT_DIR/scraper.pid"
MAX_RESTARTS=10
RESTART_DELAY=5

echo "=== OSS Scraper Auto-Start ==="
echo "Log file: $LOG_FILE"
echo "Working directory: $SCRIPT_DIR"
echo ""

check_pid() {
    if [ -f "$PID_FILE" ]; then
        PID=$(cat "$PID_FILE")
        if kill -0 "$PID" 2>/dev/null; then
            return 0
        fi
    fi
    return 1
}

stop_app() {
    if check_pid; then
        PID=$(cat "$PID_FILE")
        echo "Stopping existing process (PID: $PID)..."
        kill "$PID" 2>/dev/null
        sleep 2
        kill -9 "$PID" 2>/dev/null
        rm -f "$PID_FILE"
    fi
}

start_app() {
    echo "$(date '+%Y-%m-%d %H:%M:%S') - Starting scraper..." | tee -a "$LOG_FILE"
    npm start >> "$LOG_FILE" 2>&1 &
    echo $! > "$PID_FILE"
    echo "Scraper started with PID: $(cat $PID_FILE)"
}

restart_loop() {
    RESTART_COUNT=0
    while [ $RESTART_COUNT -lt $MAX_RESTARTS ]; do
        start_app
        
        # Wait for app to either crash or be manually stopped
        while check_pid; do
            sleep 10
        done
        
        # App crashed or stopped
        echo "$(date '+%Y-%m-%d %H:%M:%S') - App stopped, checking..." | tee -a "$LOG_FILE"
        
        # Check if it's still running
        if check_pid; then
            break
        fi
        
        RESTART_COUNT=$((RESTART_COUNT + 1))
        echo "$(date '+%Y-%m-%d %H:%M:%S') - Auto-restart attempt $RESTART_COUNT/$MAX_RESTARTS" | tee -a "$LOG_FILE"
        sleep $RESTART_DELAY
    done
    
    if [ $RESTART_COUNT -ge $MAX_RESTARTS ]; then
        echo "$(date '+%Y-%m-%d %H:%M:%S') - Max restarts reached, stopping..." | tee -a "$LOG_FILE"
    fi
}

case "${1:-start}" in
    start)
        # Check if already running
        if check_pid; then
            echo "Scraper is already running! (PID: $(cat $PID_FILE))"
            exit 1
        fi
        restart_loop
        ;;
    stop)
        stop_app
        echo "Scraper stopped."
        ;;
    restart)
        stop_app
        sleep 2
        restart_loop
        ;;
    status)
        if check_pid; then
            echo "Scraper is running (PID: $(cat $PID_FILE))"
        else
            echo "Scraper is NOT running"
        fi
        ;;
    logs)
        if [ -f "$LOG_FILE" ]; then
            tail -n 50 "$LOG_FILE"
        else
            echo "No log file found"
        fi
        ;;
    logs-f)
        tail -f "$LOG_FILE"
        ;;
    *)
        echo "Usage: $0 {start|stop|restart|status|logs|logs-f}"
        echo ""
        echo "Commands:"
        echo "  start     - Start scraper (default)"
        echo "  stop      - Stop scraper"
        echo "  restart   - Restart scraper"
        echo "  status    - Check if running"
        echo "  logs      - Show last 50 log lines"
        echo "  logs-f   - Follow log in real-time"
        exit 1
        ;;
esac